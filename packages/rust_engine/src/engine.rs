//! Only incoming MJAI events advance the live game. Recommendations and
//! riichi simulations leave the table unchanged.

use anyhow::{Context, Result};
use riichienv_core::action::{Action, ActionType};
use riichienv_core::parser::tid_to_mjai;
use riichienv_core::replay::MjaiEvent;
use riichienv_core::rule::GameRule;
use riichienv_core::state::GameState;
use riichienv_core::state_3p::GameState3P;

use crate::action_codec::rank_by_logits;
use crate::adapt::{DecisionInput, observe_3p, observe_4p};
use crate::mjai_compat::parse_line;
use crate::model::Model;

/// How many ranked candidates the engine surfaces for the HUD's multi-row
/// recommendation card (top-N by policy probability).
const SHOW_TOP_N: usize = 3;

/// How many riichi-discard candidates the lookahead surfaces. Mirrors the
/// candidate row the HUD renders under a `reach` recommendation.
const LOOKAHEAD_TOP_N: usize = 5;

#[derive(Debug, PartialEq, serde::Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum BotAction {
    Dahai {
        pai: String,
        tsumogiri: bool,
    },
    /// Only a top-ranked riichi names its discard. A lower-ranked riichi
    /// uses the decision's lookahead for display.
    Reach {
        pai: String,
    },
    Pon {
        target: u8,
        pai: String,
        consumed: Vec<String>,
    },
    Chi {
        target: u8,
        pai: String,
        consumed: Vec<String>,
    },
    Daiminkan {
        target: u8,
        pai: String,
        consumed: Vec<String>,
    },
    Ankan {
        consumed: Vec<String>,
    },
    Kakan {
        pai: String,
        consumed: Vec<String>,
    },
    /// Ron or tsumo (both are mjai `hora`); `target` is the loser (self for
    /// tsumo, the discarder for ron).
    Hora {
        target: u8,
    },
    /// Nine-terminals abortive draw (mjai `ryukyoku`).
    Kyushu,
    /// Kita / nukidora (sanma).
    Kita,
    /// No action this turn.
    Pass,
}

/// Our seat's decision at a given point.
#[derive(Debug, PartialEq, serde::Serialize)]
pub struct Decision {
    /// Normalize over all legal action IDs before selecting the top candidates.
    candidates: Vec<(BotAction, f32)>,
    /// True when exactly one action was legal before deduplication and truncation.
    forced: bool,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    riichi_lookahead: Vec<LookaheadCandidate>,
}

/// A tile the model would discard if it declared riichi right now.
#[derive(Debug, PartialEq, serde::Serialize)]
struct LookaheadCandidate {
    /// mjai tile string, e.g. `"5mr"`.
    pai: String,
    /// Policy probability of that discard, softmaxed over the riichi discards.
    prob: f32,
}

#[derive(Clone)]
enum Table {
    Four {
        state: Box<GameState>,
        /// The next event tells us whether play continues after a win in Xuezhan.
        after_hora: bool,
    },
    Three(Box<GameState3P>),
}

impl Table {
    fn new(num_players: u8, rule: GameRule) -> Self {
        if num_players == 3 {
            Self::Three(Box::new(GameState3P::new(0, true, None, 0, rule)))
        } else {
            Self::Four {
                state: Box::new(GameState::new(0, true, None, 0, rule)),
                after_hora: false,
            }
        }
    }

    fn num_players(&self) -> u8 {
        match self {
            Self::Four { .. } => 4,
            Self::Three(_) => 3,
        }
    }

    fn observe(&mut self, seat: u8) -> DecisionInput {
        match self {
            Self::Four { state, .. } => observe_4p(state, seat),
            Self::Three(state) => observe_3p(state, seat),
        }
    }

    fn apply(&mut self, ev: MjaiEvent, seat: u8) {
        let ankan = matches!(ev, MjaiEvent::Ankan { .. });
        match self {
            Self::Four { state, after_hora } => {
                crate::xuezhan::before_event(state, *after_hora, &ev);
                *after_hora = matches!(ev, MjaiEvent::Hora { .. });
                state.apply_mjai_event(ev);
                // 0.4.12 checks the river for kokushi, but skips missed wins.
                if ankan {
                    state.active_players.retain(|&seat| {
                        let p = &state.players[seat as usize];
                        !p.missed_agari_riichi && !p.missed_agari_doujun
                    });
                }
            }
            Self::Three(state) => {
                let kita = matches!(ev, MjaiEvent::Kita { .. });
                state.apply_mjai_event(ev);
                // The replay path supplies the ron target, but the observation
                // still reads the previous discard instead of the exposed North.
                if kita && let Some(ron) = state.decision_points[seat as usize].first() {
                    state.last_discard = ron.target.zip(ron.tile);
                } else if ankan {
                    state.active_players.retain(|&seat| {
                        let p = &state.players[seat as usize];
                        !p.missed_agari_riichi && !p.missed_agari_doujun
                    });
                }
            }
        }
    }
}

pub struct Engine {
    table: Table,
    model: Model,
    seat: u8,
}

impl Engine {
    pub fn new(
        model_bytes: Vec<u8>,
        num_players: u8,
        seat: u8,
        can_rob_closed_kan: bool,
    ) -> Result<Self> {
        let rule = GameRule {
            allows_ron_on_ankan_for_kokushi_musou: can_rob_closed_kan,
            ..GameRule::default_tenhou()
        };
        Ok(Self {
            model: Model::from_safetensors(model_bytes, num_players)?,
            table: Table::new(num_players, rule),
            seat,
        })
    }

    pub fn reset(&mut self) {
        let rule = match &self.table {
            Table::Four { state, .. } => state.rule,
            Table::Three(state) => state.rule,
        };
        self.table = Table::new(self.table.num_players(), rule);
    }

    pub fn feed_line(&mut self, line: &str) -> bool {
        let Some(ev) = parse_line(line, self.table.num_players()) else {
            return false;
        };
        self.table.apply(ev, self.seat);
        true
    }

    fn rank(&self, input: &DecisionInput, limit: usize) -> Result<Vec<(Action, f32)>> {
        if input.legal.is_empty() {
            return Ok(Vec::new());
        }
        let logits = self.model.forward_logits(&input.features.encode())?;
        Ok(rank_by_logits(
            &input.legal,
            &logits,
            input.features.num_players,
            limit,
        ))
    }

    fn rank_reach_discards(&self) -> Result<Vec<(u8, f32)>> {
        let mut table = self.table.clone();
        table.apply(
            MjaiEvent::Reach {
                actor: self.seat as usize,
            },
            self.seat,
        );
        let input = table.observe(self.seat);
        let ranked = self.rank(&input, input.legal.len())?;
        Ok(lookahead_from_ranked(ranked))
    }

    pub fn decide(&mut self) -> Result<Option<Decision>> {
        let input = self.table.observe(self.seat);
        let mut ranked = self.rank(&input, SHOW_TOP_N)?;
        let reach = ranked
            .iter()
            .position(|(action, _)| action.action_type == ActionType::Riichi);
        let lookahead = if reach.is_some() {
            self.rank_reach_discards().unwrap_or_default()
        } else {
            Vec::new()
        };

        // A top-ranked riichi needs a discard. Keep the other moves if lookahead fails.
        if reach == Some(0) && lookahead.is_empty() {
            ranked.remove(0);
        }
        if ranked.is_empty() {
            return Ok(None);
        }

        let candidates = build_candidates(
            &ranked,
            self.seat,
            input.last_discarder,
            input.features.drawn_tile,
            lookahead.first().map(|&(tile, _)| tile),
        )?;
        Ok(Some(Decision {
            candidates,
            forced: input.legal.len() == 1,
            riichi_lookahead: lookahead
                .into_iter()
                .map(|(tile, prob)| LookaheadCandidate {
                    pai: tid_to_mjai(tile),
                    prob,
                })
                .collect(),
        }))
    }
}

/// Map a ranked `(Action, prob)` list into displayable `(BotAction, prob)`
/// candidates.
fn build_candidates(
    ranked: &[(Action, f32)],
    seat: u8,
    last_discarder: Option<u8>,
    drawn: Option<u8>,
    chosen_reach_discard: Option<u8>,
) -> Result<Vec<(BotAction, f32)>> {
    ranked
        .iter()
        .enumerate()
        .map(|(i, (a, p))| {
            let reach = if i == 0 { chosen_reach_discard } else { None };
            Ok((build_bot_action(a, seat, last_discarder, drawn, reach)?, *p))
        })
        .collect()
}

/// Keep the actual discards, best first: a riichi turn can also offer a pass or
/// a call in principle, and those are not tiles the HUD can render.
fn lookahead_from_ranked(ranked: Vec<(Action, f32)>) -> Vec<(u8, f32)> {
    ranked
        .into_iter()
        .filter_map(|(a, prob)| match a.action_type {
            ActionType::Discard => a.tile.map(|tile| (tile, prob)),
            _ => None,
        })
        .take(LOOKAHEAD_TOP_N)
        .collect()
}

/// Turn a riichienv `Action` (plus the little bit of table context the reply
/// needs) into a [`BotAction`].
///
/// `last_discarder` is a **seat id**, taken from `GameState::last_discard.0`.
/// It identifies the seat targeted by a call. Ron carries its own payer because
/// a North extraction can be robbed without a preceding discard.
fn build_bot_action(
    a: &Action,
    seat: u8,
    last_discarder: Option<u8>,
    drawn: Option<u8>,
    chosen_reach_discard: Option<u8>,
) -> Result<BotAction> {
    let consumed = |a: &Action| a.consume_tiles.iter().map(|&t| tid_to_mjai(t)).collect();
    let target = || last_discarder.context("Call without a discarder");
    let pai = || a.tile.map(tid_to_mjai).context("Action without a tile");
    Ok(match a.action_type {
        ActionType::Discard => BotAction::Dahai {
            pai: pai()?,
            tsumogiri: drawn == a.tile,
        },
        ActionType::Riichi => BotAction::Reach {
            pai: chosen_reach_discard.map(tid_to_mjai).unwrap_or_default(),
        },
        ActionType::Pon => BotAction::Pon {
            target: target()?,
            pai: pai()?,
            consumed: consumed(a),
        },
        ActionType::Chi => BotAction::Chi {
            target: target()?,
            pai: pai()?,
            consumed: consumed(a),
        },
        ActionType::Daiminkan => BotAction::Daiminkan {
            target: target()?,
            pai: pai()?,
            consumed: consumed(a),
        },
        ActionType::Ankan => BotAction::Ankan {
            consumed: consumed(a),
        },
        ActionType::Kakan => BotAction::Kakan {
            pai: pai()?,
            consumed: consumed(a),
        },
        ActionType::Tsumo => BotAction::Hora { target: seat },
        ActionType::Ron => BotAction::Hora {
            target: a.target.context("Ron without a payer")?,
        },
        ActionType::KyushuKyuhai => BotAction::Kyushu,
        ActionType::Kita => BotAction::Kita,
        ActionType::Pass => BotAction::Pass,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn act(kind: ActionType, tile: Option<u8>, consumed: Vec<u8>) -> Action {
        Action::new(kind, tile, consumed, Some(0))
    }

    fn table_with_hand(n: u8, oya: u8, hand: &str, events: &[&str]) -> Table {
        let rule = GameRule {
            allows_ron_on_ankan_for_kokushi_musou: true,
            ..GameRule::default_tenhou()
        };
        let mut table = Table::new(n, rule);
        let mut tehais = vec![vec!["?".to_owned(); 13]; n as usize];
        tehais[0] = hand.split_whitespace().map(str::to_owned).collect();
        table.apply(
            MjaiEvent::StartKyoku {
                bakaze: "E".into(),
                kyoku: oya + 1,
                honba: 0,
                kyoutaku: 0,
                oya,
                scores: if n == 3 {
                    vec![35000; 3]
                } else {
                    vec![25000; 4]
                },
                dora_marker: "2p".into(),
                tehais,
            },
            0,
        );
        for line in events {
            table.apply(parse_line(line, n).unwrap(), 0);
        }
        table
    }

    #[test]
    fn discard_observation_separates_the_tile_from_the_discarder() {
        for n in [3, 4] {
            let mut table = table_with_hand(
                n,
                1,
                "1p 2p 3p 4p 5p 6p 7p 8p 9p 1s 2s 9s 9s",
                &[
                    r#"{"type":"tsumo","actor":1,"pai":"?"}"#,
                    r#"{"type":"dahai","actor":1,"pai":"9s","tsumogiri":true}"#,
                ],
            );
            let input = table.observe(0);
            assert_eq!(input.last_discarder, Some(1));
            assert_eq!(
                input.features.last_discard.map(tid_to_mjai).as_deref(),
                Some("9s")
            );
            let legal: Vec<_> = input.legal.iter().map(|a| a.action_type).collect();
            assert_eq!(legal.len(), 2);
            assert!(legal.contains(&ActionType::Pon));
            assert!(legal.contains(&ActionType::Pass));
        }
    }

    #[test]
    fn missed_wins_block_a_concealed_kan_ron() {
        for n in [3, 4] {
            let before_kan = table_with_hand(
                n,
                1,
                "9m 9m 1p 9p 1s 9s E S W N P F C",
                &[r#"{"type":"tsumo","actor":1,"pai":"?"}"#],
            );
            // All four copies of 1m are in the kan, so we cannot simulate a
            // missed 1m discard. Exercise the two furiten flags in isolation.
            for (temporary, riichi) in [(false, false), (true, false), (false, true)] {
                let mut table = before_kan.clone();
                match &mut table {
                    Table::Four { state, .. } => {
                        state.players[0].missed_agari_doujun = temporary;
                        state.players[0].missed_agari_riichi = riichi;
                    }
                    Table::Three(state) => {
                        state.players[0].missed_agari_doujun = temporary;
                        state.players[0].missed_agari_riichi = riichi;
                    }
                }
                table.apply(
                    MjaiEvent::Ankan {
                        actor: 1,
                        consumed: vec!["1m".into(); 4],
                    },
                    0,
                );
                let input = table.observe(0);
                let tiles = &input.features.seats[1].meld_tiles;
                assert_eq!(tiles.len(), 4);
                assert!(tiles.iter().all(|&tile| tid_to_mjai(tile) == "1m"));
                assert_eq!(input.legal.is_empty(), temporary || riichi);
            }
        }
    }

    #[test]
    fn north_extraction_updates_the_observed_tile_and_kita_count() {
        for draw in [
            r#"{"type":"tsumo","actor":1,"pai":"?"}"#,
            r#"{"type":"tsumo","actor":1,"pai":"N"}"#,
        ] {
            let mut table = table_with_hand(
                3,
                0,
                "1p 1p 1p 2p 2p 2p 3p 3p 3p 4s 4s 4s N",
                &[
                    r#"{"type":"tsumo","actor":0,"pai":"C"}"#,
                    r#"{"type":"dahai","actor":0,"pai":"C","tsumogiri":true}"#,
                    draw,
                    r#"{"type":"kita","actor":1,"pai":"N"}"#,
                ],
            );
            let input = table.observe(0);
            assert_eq!(input.last_discarder, Some(1));
            assert_eq!(
                input.features.last_discard.map(tid_to_mjai).as_deref(),
                Some("N")
            );
            assert_eq!(input.features.seats[1].kita_count, 1);
        }
    }

    // ---------- `build_bot_action` field mapping (pure) ----------

    #[test]
    fn calls_target_the_discarder_and_ron_uses_the_actual_payer() {
        let discarder = Some(3u8);
        let seat = 0u8;

        let pon = build_bot_action(
            &act(ActionType::Pon, Some(4), vec![5, 6]),
            seat,
            discarder,
            None,
            None,
        );
        assert_eq!(
            pon.unwrap(),
            BotAction::Pon {
                target: 3,
                pai: "2m".into(),
                consumed: vec!["2m".into(), "2m".into()],
            }
        );

        let chi = build_bot_action(
            &act(ActionType::Chi, Some(4), vec![8, 12]),
            seat,
            discarder,
            None,
            None,
        );
        assert!(matches!(chi.unwrap(), BotAction::Chi { target: 3, .. }));

        let kan = build_bot_action(
            &act(ActionType::Daiminkan, Some(4), vec![5, 6, 7]),
            seat,
            discarder,
            None,
            None,
        );
        assert!(matches!(
            kan.unwrap(),
            BotAction::Daiminkan { target: 3, .. }
        ));

        let ron = build_bot_action(
            &act(ActionType::Ron, None, vec![]).with_target(1),
            seat,
            discarder,
            None,
            None,
        );
        assert_eq!(ron.unwrap(), BotAction::Hora { target: 1 });
    }

    #[test]
    fn tsumo_targets_self() {
        let seat = 2u8;
        let tsumo = build_bot_action(
            &act(ActionType::Tsumo, None, vec![]),
            seat,
            Some(1),
            None,
            None,
        );
        assert_eq!(tsumo.unwrap(), BotAction::Hora { target: seat });
    }

    #[test]
    fn missing_targets_and_tiles_cannot_become_actions() {
        for kind in [
            ActionType::Ron,
            ActionType::Pon,
            ActionType::Chi,
            ActionType::Daiminkan,
        ] {
            let claim = act(kind, Some(4), vec![]);
            assert!(build_bot_action(&claim, 2, None, None, None).is_err());
        }
        let discard = act(ActionType::Discard, None, vec![]);
        assert!(build_bot_action(&discard, 2, None, None, None).is_err());
    }

    #[test]
    fn discard_marks_tsumogiri_only_for_the_drawn_tile() {
        let drawn = Some(88u8); // 5sr
        let a = act(ActionType::Discard, Some(88), vec![]);
        assert_eq!(
            build_bot_action(&a, 0, None, drawn, None).unwrap(),
            BotAction::Dahai {
                pai: "5sr".into(),
                tsumogiri: true
            }
        );
        let a = act(ActionType::Discard, Some(0), vec![]);
        assert_eq!(
            build_bot_action(&a, 0, None, drawn, None).unwrap(),
            BotAction::Dahai {
                pai: "1m".into(),
                tsumogiri: false
            }
        );
    }

    #[test]
    fn closed_calls_and_terminals_map_without_a_target() {
        assert_eq!(
            build_bot_action(
                &act(ActionType::Ankan, None, vec![0, 1, 2, 3]),
                0,
                Some(2),
                None,
                None
            )
            .unwrap(),
            BotAction::Ankan {
                consumed: vec!["1m".into(), "1m".into(), "1m".into(), "1m".into()],
            }
        );
        assert!(matches!(
            build_bot_action(
                &act(ActionType::Kakan, Some(0), vec![1]),
                0,
                Some(2),
                None,
                None
            ),
            Ok(BotAction::Kakan { .. })
        ));
        assert_eq!(
            build_bot_action(
                &act(ActionType::KyushuKyuhai, None, vec![]),
                0,
                None,
                None,
                None
            )
            .unwrap(),
            BotAction::Kyushu
        );
        assert_eq!(
            build_bot_action(&act(ActionType::Kita, None, vec![]), 0, None, None, None).unwrap(),
            BotAction::Kita
        );
        assert_eq!(
            build_bot_action(&act(ActionType::Pass, None, vec![]), 0, None, None, None).unwrap(),
            BotAction::Pass
        );
    }

    #[test]
    fn riichi_carries_the_predicted_discard() {
        let a = act(ActionType::Riichi, None, vec![]);
        assert_eq!(
            build_bot_action(&a, 0, None, None, Some(36)).unwrap(),
            BotAction::Reach { pai: "1p".into() }
        );
    }

    /// Regression: `feed_line` must apply the pre-parse `nukidora`→`kita` rename.
    /// Parsed straight through serde, a Tenhou sanma nukidora becomes
    /// `MjaiEvent::Other` and is dropped — the engine's kita counts would drift
    /// silently away from the real table.
    #[test]
    fn feed_line_applies_the_nukidora_rename() {
        let h = r#"["1m","9m","1p","2p","3p","4p","5p","6p","7p","8p","9p","N","N"]"#;
        let mut eng = crate::defaults::engine(3, 0).expect("bundled 3p weights");
        assert!(eng.feed_line(r#"{"type":"start_game","names":["a","b","c",""]}"#));
        assert!(eng.feed_line(&format!(
            r#"{{"type":"start_kyoku","bakaze":"E","dora_marker":"1s","kyoku":1,"honba":0,
                 "kyotaku":0,"oya":0,"scores":[35000,35000,35000,0],
                 "tehais":[{h},{h},{h},{h}]}}"#
        )));
        assert!(eng.feed_line(r#"{"type":"tsumo","actor":0,"pai":"9p"}"#));
        assert!(
            eng.feed_line(r#"{"type":"nukidora","actor":0}"#),
            "a nukidora must reach the engine, not be skipped as an unknown type"
        );

        // Unmodelled / blank / malformed lines are skipped, not applied.
        assert!(!eng.feed_line(""));
        assert!(!eng.feed_line("{oops"));
        assert!(!eng.feed_line(r#"{"type":"some_future_event"}"#));
    }

    /// The spelling the bridge now emits on the live path: mjai 3p `kita`.
    /// `parse_line` passes it through untouched.
    #[test]
    fn feed_line_accepts_the_live_kita_spelling() {
        let h = r#"["1m","9m","1p","2p","3p","4p","5p","6p","7p","8p","9p","N","N"]"#;
        let mut eng = crate::defaults::engine(3, 0).expect("bundled 3p weights");
        assert!(eng.feed_line(r#"{"type":"start_game","names":["a","b","c",""]}"#));
        assert!(eng.feed_line(&format!(
            r#"{{"type":"start_kyoku","bakaze":"E","dora_marker":"1s","kyoku":1,"honba":0,
                 "kyotaku":0,"oya":0,"scores":[35000,35000,35000,0],
                 "tehais":[{h},{h},{h},{h}]}}"#
        )));
        assert!(eng.feed_line(r#"{"type":"tsumo","actor":0,"pai":"9p"}"#));
        assert!(
            eng.feed_line(r#"{"type":"kita","actor":0,"pai":"N"}"#),
            "the live kita spelling must reach the engine as-is"
        );
    }

    #[test]
    fn feed_sanitizes_four_seat_sanma_start_kyoku() {
        let h = r#"["1m","9m","1p","2p","3p","4p","5p","6p","7p","8p","9p","1s","2s"]"#;
        let mut eng = crate::defaults::engine(3, 0).expect("bundled 3p weights");
        assert!(eng.feed_line(r#"{"type":"start_game","names":["a","b","c","d"]}"#));
        assert!(eng.feed_line(&format!(
            r#"{{"type":"start_kyoku","bakaze":"E","dora_marker":"1s","kyoku":1,"honba":0,
                 "kyotaku":0,"oya":0,"scores":[35000,35000,35000,0],
                 "tehais":[{h},{h},{h},{h}]}}"#
        )));
        assert!(eng.feed_line(r#"{"type":"tsumo","actor":0,"pai":"9p"}"#));
        let d = eng.decide().expect("forward pass");
        assert!(d.is_some(), "our own draw is a decision point");
    }

    // ---------- xuezhan: a win that does not end the hand ----------

    #[test]
    fn ronned_declaration_only_forces_tsumogiri_if_accepted() {
        let mut eng = crate::defaults::engine(4, 0).expect("bundled 4p weights");
        let hand = r#"["1m","2m","3m","4m","5m","6m","1p","2p","3p","4s","5s","6s","E"]"#;
        let hidden = r#"["?","?","?","?","?","?","?","?","?","?","?","?","?"]"#;
        for accepted in [false, true] {
            assert!(eng.feed_line(r#"{"type":"start_game","names":["a","b","c","d"]}"#));
            assert!(eng.feed_line(&format!(
                r#"{{"type":"start_kyoku","bakaze":"E","dora_marker":"2m","kyoku":1,"honba":0,
                "kyotaku":0,"oya":0,"scores":[25000,25000,25000,25000],
                "tehais":[{hand},{hidden},{hidden},{hidden}]}}"#
            )));
            assert!(eng.feed_line(r#"{"type":"tsumo","actor":0,"pai":"9p"}"#));
            assert!(eng.feed_line(r#"{"type":"reach","actor":0}"#));
            assert!(eng.feed_line(r#"{"type":"dahai","actor":0,"pai":"9p","tsumogiri":true}"#));
            if accepted {
                assert!(eng.feed_line(r#"{"type":"reach_accepted","actor":0}"#));
            }
            assert!(eng.feed_line(r#"{"type":"hora","actor":1,"target":0,"pai":"9p"}"#));
            assert!(eng.feed_line(r#"{"type":"tsumo","actor":0,"pai":"9s"}"#));
            let decision = eng.decide().unwrap().expect("discard decision");
            assert_eq!(decision.forced, accepted);
            if accepted {
                assert!(
                    matches!(decision.candidates[0].0, BotAction::Dahai { ref pai, tsumogiri: true } if pai == "9s")
                );
            } else {
                assert!(decision.candidates.iter().any(|(a, _)| matches!(
                    a,
                    BotAction::Dahai {
                        tsumogiri: false,
                        ..
                    }
                )));
            }
        }
    }

    /// A blood battle settles up to three wins inside one hand and plays on
    /// after the first two. riichienv ends the hand on every `hora`, so the
    /// engine has to undo that when the hand keeps going — otherwise it goes
    /// silent (every legal set is empty while `is_done` is set) from the first
    /// win until the next `start_kyoku`.
    #[test]
    fn a_mid_hand_win_keeps_the_engine_in_the_round() {
        let h = r#"["1m","1m","2m","3m","4m","5p","6p","7p","8p","9p","1s","2s","3s"]"#;
        let mut eng = crate::defaults::engine(4, 0).expect("bundled 4p weights");
        assert!(eng.feed_line(r#"{"type":"start_game","names":["a","b","c","d"]}"#));
        assert!(eng.feed_line(&format!(
            r#"{{"type":"start_kyoku","bakaze":"E","dora_marker":"1s","kyoku":1,"honba":0,
                 "kyotaku":0,"oya":0,"scores":[25000,25000,25000,25000],
                 "tehais":[{h},{h},{h},{h}]}}"#
        )));
        // Seat 1 draws its winning tile and wins; two seats are still playing.
        assert!(eng.feed_line(r#"{"type":"tsumo","actor":1,"pai":"9s"}"#));
        assert!(eng.feed_line(
            r#"{"type":"hora","actor":1,"target":1,"pai":"9s",
                "scores":[25000,27000,24000,24000],"deltas":[0,2000,-1000,-1000]}"#
        ));
        assert!(eng.feed_line(r#"{"type":"tsumo","actor":0,"pai":"4s"}"#));

        assert!(
            eng.decide().expect("forward pass").is_some(),
            "the hand carries on after a mid-hand win, so our draw is still a decision"
        );
    }

    /// The other half of the same rule: when a win *does* end the hand, the next
    /// event must not revive it. `end_kyoku` is what tells the two apart.
    #[test]
    fn a_win_that_ends_the_hand_stays_over() {
        let h = r#"["1m","1m","2m","3m","4m","5p","6p","7p","8p","9p","1s","2s","3s"]"#;
        let mut eng = crate::defaults::engine(4, 0).expect("bundled 4p weights");
        assert!(eng.feed_line(r#"{"type":"start_game","names":["a","b","c","d"]}"#));
        assert!(eng.feed_line(&format!(
            r#"{{"type":"start_kyoku","bakaze":"E","dora_marker":"1s","kyoku":1,"honba":0,
                 "kyotaku":0,"oya":0,"scores":[25000,25000,25000,25000],
                 "tehais":[{h},{h},{h},{h}]}}"#
        )));
        assert!(eng.feed_line(r#"{"type":"tsumo","actor":1,"pai":"9s"}"#));
        assert!(eng.feed_line(
            r#"{"type":"hora","actor":1,"target":1,"pai":"9s",
                "scores":[25000,27000,24000,24000],"deltas":[0,2000,-1000,-1000]}"#
        ));
        assert!(eng.feed_line(r#"{"type":"end_kyoku"}"#));
        assert!(eng.feed_line(r#"{"type":"tsumo","actor":0,"pai":"4s"}"#));

        assert!(
            eng.decide().expect("forward pass").is_none(),
            "a finished hand must stay finished"
        );
    }

    // ---------- riichi lookahead ----------

    /// The lookahead row only ever holds discards, in rank order, capped at
    /// `LOOKAHEAD_TOP_N`: the HUD renders tiles, never passes or calls.
    #[test]
    fn lookahead_keeps_the_best_discards() {
        let ranked = vec![
            (act(ActionType::Discard, Some(4), vec![]), 0.30),
            (act(ActionType::Pass, None, vec![]), 0.20),
            (act(ActionType::Discard, Some(8), vec![]), 0.15),
            (act(ActionType::Ankan, None, vec![0, 1, 2, 3]), 0.10),
            (act(ActionType::Discard, Some(12), vec![]), 0.08),
        ];
        assert_eq!(
            lookahead_from_ranked(ranked),
            vec![(4, 0.30), (8, 0.15), (12, 0.08)]
        );

        let many: Vec<(Action, f32)> = (0..10u8)
            .map(|tile| (act(ActionType::Discard, Some(tile), vec![]), 0.1))
            .collect();
        assert_eq!(lookahead_from_ranked(many).len(), LOOKAHEAD_TOP_N);
    }

    /// Riichi lookahead end to end: when riichi is on offer, the decision also
    /// carries the ranked discards the model would make *after* declaring it —
    /// computed on a state clone, so the live game must stay untouched (applying
    /// the reach for real would corrupt the table).
    #[test]
    fn riichi_lookahead_matches_the_predicted_discard() {
        // 4 sets + tanki on 6p: drawing 9p leaves a hand where riichi is a
        // natural option, and the discard choice is what the lookahead ranks.
        let ours = r#"["1m","2m","3m","4m","5m","6m","7m","8m","9m","2p","3p","4p","6p"]"#;
        let other = r#"["1m","2m","3m","4m","5m","6m","7m","8m","9m","1p","2p","3p","4p"]"#;
        let mut eng = crate::defaults::engine(4, 0).expect("bundled 4p weights");
        assert!(eng.feed_line(r#"{"type":"start_game","names":["a","b","c","d"]}"#));
        assert!(eng.feed_line(&format!(
            r#"{{"type":"start_kyoku","bakaze":"E","dora_marker":"2m","kyoku":1,"honba":0,
                 "kyotaku":0,"oya":1,"scores":[25000,25000,25000,25000],
                 "tehais":[{ours},{other},{other},{other}]}}"#
        )));
        assert!(eng.feed_line(r#"{"type":"tsumo","actor":0,"pai":"9p"}"#));

        let first = eng
            .decide()
            .expect("forward pass")
            .expect("our own draw is a decision point");
        let offers_reach = first
            .candidates
            .iter()
            .any(|(a, _)| matches!(a, BotAction::Reach { .. }));
        assert!(
            offers_reach,
            "fixture invalid: the model offers no riichi here ({:?})",
            first.candidates.iter().map(|(a, _)| a).collect::<Vec<_>>()
        );

        assert!(
            !first.riichi_lookahead.is_empty(),
            "a reach whose discard cannot be named would have been dropped"
        );
        assert!(
            first.riichi_lookahead.len() <= LOOKAHEAD_TOP_N,
            "the lookahead row must respect the HUD's candidate count"
        );
        assert!(
            first
                .riichi_lookahead
                .windows(2)
                .all(|w| w[0].prob >= w[1].prob),
            "lookahead candidates must be ranked by probability: {:?}",
            first.riichi_lookahead
        );
        // Every candidate has to be a tile we actually hold.
        let hand: Vec<String> = serde_json::from_str::<Vec<String>>(ours)
            .expect("valid hand")
            .into_iter()
            .chain(std::iter::once("9p".to_string()))
            .collect();
        for candidate in &first.riichi_lookahead {
            assert!(
                hand.contains(&candidate.pai),
                "lookahead suggests {} which is not in hand {hand:?}",
                candidate.pai
            );
        }

        // A top-ranked reach names the discard the lookahead ranked first.
        if let Some((BotAction::Reach { pai }, _)) = first.candidates.first() {
            assert_eq!(*pai, first.riichi_lookahead[0].pai);
        }

        // `decide()` is read-only: simulating the reach on a clone must not have
        // applied it to the live state.
        let second = eng.decide().expect("forward pass").expect("still our turn");
        assert_eq!(second, first);
    }
}
