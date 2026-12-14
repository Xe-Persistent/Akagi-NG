//! Adapters that turn a riichienv-core observation into our [`EncInput`].

use riichienv_core::action::Action;
use riichienv_core::observation::Observation;
use riichienv_core::observation_3p::Observation3P;
use riichienv_core::state::GameState;
use riichienv_core::state_3p::GameState3P;

use crate::obs::{EncInput, SeatFeat};

pub struct DecisionInput {
    pub features: EncInput,
    pub legal: Vec<Action>,
    pub last_discarder: Option<u8>,
}

pub fn observe_4p(state: &mut GameState, seat: u8) -> DecisionInput {
    let obs = state.get_observation(seat);
    DecisionInput {
        features: enc_input_4p(&obs, state.turn_count),
        legal: obs.legal_actions_method(),
        last_discarder: state.last_discard.map(|(pid, _)| pid),
    }
}

pub fn observe_3p(state: &mut GameState3P, seat: u8) -> DecisionInput {
    let kita = std::array::from_fn(|i| state.players[i].kita_tiles.len() as u8);
    let obs = state.get_observation(seat);
    DecisionInput {
        features: enc_input_3p(&obs, state.turn_count, kita),
        legal: obs
            .legal_actions_method()
            .into_iter()
            .map(|a| a.0)
            .collect(),
        last_discarder: state.last_discard.map(|(pid, _)| pid),
    }
}

fn enc_input_4p(obs: &Observation, turn_count: u32) -> EncInput {
    let pid = obs.player_id as usize;
    let oya = obs.oya as usize;

    let seats: Vec<SeatFeat> = (0..4)
        .map(|k| {
            let rel = (pid + k) % 4;
            SeatFeat {
                discards: obs.discards[rel].iter().map(|&t| t as u8).collect(),
                meld_tiles: obs.melds[rel]
                    .iter()
                    .flat_map(|m| m.tiles.iter().copied())
                    .collect(),
                riichi_declared: obs.riichi_declared[rel],
                riichi_tile: obs.riichi_sutehais[rel],
                score: obs.scores[rel],
                kita_count: 0,
            }
        })
        .collect();

    EncInput {
        num_players: 4,
        hand: obs.hands[pid].iter().map(|&t| t as u8).collect(),
        drawn_tile: obs.drawn_tile,
        waits: obs.waits.clone(),
        is_tenpai: obs.is_tenpai,
        dora_indicators: obs.dora_indicators.iter().map(|&t| t as u8).collect(),
        seats,
        last_discard: obs.last_discard.map(|tile| tile as u8),
        round_wind: obs.round_wind,
        seat_wind: ((pid + 4 - oya) % 4) as u8,
        honba: obs.honba,
        riichi_sticks: obs.riichi_sticks,
        turn_count,
        is_dealer: pid == oya,
        kyoku_index: obs.kyoku_index,
        self_riichi: obs.riichi_declared[pid],
    }
}

fn enc_input_3p(obs: &Observation3P, turn_count: u32, kita_counts: [u8; 3]) -> EncInput {
    let pid = obs.player_id as usize;
    let oya = obs.oya as usize;

    let seats: Vec<SeatFeat> = (0..3)
        .map(|k| {
            let rel = (pid + k) % 3;
            SeatFeat {
                discards: obs.discards[rel].iter().map(|&t| t as u8).collect(),
                meld_tiles: obs.melds[rel]
                    .iter()
                    .flat_map(|m| m.tiles.iter().copied())
                    .collect(),
                riichi_declared: obs.riichi_declared[rel],
                riichi_tile: obs.riichi_sutehais[rel],
                score: obs.scores[rel],
                kita_count: kita_counts[rel],
            }
        })
        .collect();

    EncInput {
        num_players: 3,
        hand: obs.hands[pid].iter().map(|&t| t as u8).collect(),
        drawn_tile: obs.drawn_tile,
        waits: obs.waits.clone(),
        is_tenpai: obs.is_tenpai,
        dora_indicators: obs.dora_indicators.iter().map(|&t| t as u8).collect(),
        seats,
        last_discard: obs.last_discard.map(|tile| tile as u8),
        round_wind: obs.round_wind,
        seat_wind: ((pid + 3 - oya) % 3) as u8,
        honba: obs.honba,
        riichi_sticks: obs.riichi_sticks,
        turn_count,
        is_dealer: pid == oya,
        kyoku_index: obs.kyoku_index,
        self_riichi: obs.riichi_declared[pid],
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::obs::last_discard_channel;
    use crate::tiles::{tile_dim, tile_index};
    use riichienv_core::replay::MjaiEvent;
    use riichienv_core::rule::GameRule;

    fn ev(line: &str) -> MjaiEvent {
        serde_json::from_str(line).expect("valid mjai event")
    }

    #[test]
    fn last_discard_plane_holds_the_tile_not_the_discarder_seat() {
        let hand = r#"["1m","2m","3m","4m","5m","6m","7m","8m","9m","1p","2p","3p","4p"]"#;
        let mut state = GameState::new(0, true, None, 0, GameRule::default_tenhou());
        state.apply_mjai_event(ev(r#"{"type":"start_game","names":["a","b","c","d"]}"#));
        state.apply_mjai_event(ev(&format!(
            r#"{{"type":"start_kyoku","bakaze":"E","dora_marker":"2m","kyoku":1,"honba":0,
                 "kyotaku":0,"oya":0,"scores":[25000,25000,25000,25000],
                 "tehais":[{hand},{hand},{hand},{hand}]}}"#
        )));
        // Seat 1 discards 9s (tile34 26) — a tile whose index can never be
        // confused with a seat number.
        state.apply_mjai_event(ev(r#"{"type":"tsumo","actor":1,"pai":"9s"}"#));
        state.apply_mjai_event(ev(
            r#"{"type":"dahai","actor":1,"pai":"9s","tsumogiri":true}"#,
        ));

        let buf = observe_4p(&mut state, 0).features.encode();
        let t = tile_dim(4);
        let base = last_discard_channel(4) * t;
        let nine_sou = tile_index(104, 4).unwrap(); // 9s -> tile34 26

        assert_eq!(buf[base + nine_sou], 1.0, "9s cell must be set");
        assert_eq!(
            buf[base], 0.0,
            "tile34 0 (1m) must be clear — it is what the discarder's pid 1 \
             would have encoded to"
        );
        assert_eq!(
            buf[base..base + t].iter().filter(|v| **v != 0.0).count(),
            1,
            "the plane is a one-hot"
        );
    }

    /// No discard on the table yet (our own draw) ⇒ the plane is all zeros.
    #[test]
    fn last_discard_plane_is_empty_before_any_discard() {
        let hand = r#"["1m","2m","3m","4m","5m","6m","7m","8m","9m","1p","2p","3p","4p"]"#;
        let mut state = GameState::new(0, true, None, 0, GameRule::default_tenhou());
        state.apply_mjai_event(ev(r#"{"type":"start_game","names":["a","b","c","d"]}"#));
        state.apply_mjai_event(ev(&format!(
            r#"{{"type":"start_kyoku","bakaze":"E","dora_marker":"2m","kyoku":1,"honba":0,
                 "kyotaku":0,"oya":0,"scores":[25000,25000,25000,25000],
                 "tehais":[{hand},{hand},{hand},{hand}]}}"#
        )));
        state.apply_mjai_event(ev(r#"{"type":"tsumo","actor":0,"pai":"5p"}"#));

        let buf = observe_4p(&mut state, 0).features.encode();
        let t = tile_dim(4);
        let base = last_discard_channel(4) * t;
        assert!(
            buf[base..base + t].iter().all(|v| *v == 0.0),
            "no discard on the table yet"
        );
    }
}
