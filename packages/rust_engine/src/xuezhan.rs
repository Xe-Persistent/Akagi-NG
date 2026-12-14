//! Keep a blood battle running after a mid-hand win.
//!
//! riichienv-core settles scores on each MJAI win and ends the hand. A blood
//! battle continues until the table sends a round boundary, so only the
//! completion flag and a voided riichi declaration need adjustments here.

use riichienv_core::replay::MjaiEvent;
use riichienv_core::state::GameState;

/// Whether this event ends (or starts) a hand rather than continuing the one in
/// progress. Anything else after a win means the win was a mid-hand settlement.
fn ends_round(ev: &MjaiEvent) -> bool {
    matches!(
        ev,
        MjaiEvent::StartGame { .. }
            | MjaiEvent::StartKyoku { .. }
            | MjaiEvent::Ryukyoku { .. }
            | MjaiEvent::EndKyoku
            | MjaiEvent::EndGame
    )
}

/// Clear the terminal flag when play resumes after a settlement. A ron on a
/// declaration also voids its riichi markers unless the table accepted it.
pub(crate) fn before_event(state: &mut GameState, after_hora: bool, event: &MjaiEvent) {
    if after_hora && !ends_round(event) {
        state.is_done = false;
    }
    match event {
        MjaiEvent::Dahai { actor, .. } if state.players[*actor].riichi_stage => {
            state.riichi_pending_acceptance = Some(*actor as u8);
        }
        MjaiEvent::Dora { .. } => {}
        MjaiEvent::Hora { actor, target, .. } => {
            if state.riichi_pending_acceptance.take() == Some(*target as u8) && actor != target {
                state.players[*target].riichi_declared = false;
                state.riichi_sutehais[*target] = None;
            }
        }
        _ => state.riichi_pending_acceptance = None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use riichienv_core::rule::GameRule;
    use riichienv_core::state::legal_actions::GameStateLegalActions;

    fn ev(line: &str) -> MjaiEvent {
        serde_json::from_str(line).expect("valid mjai event")
    }

    const HAND: &str = r#"["1m","2m","3m","4m","5m","6m","1p","2p","3p","4p","5p","6p","7p"]"#;
    const JUNK: &str = r#"["1m","9m","1p","9p","1s","9s","1z","2z","3z","4z","5z","6z","7z"]"#;

    /// Seat 0 has just won on its own draw, two seats still to play.
    fn state_after_win() -> GameState {
        let mut state = GameState::new(0, true, None, 0, GameRule::default_tenhou());
        state.apply_mjai_event(ev(r#"{"type":"start_game","names":["a","b","c","d"]}"#));
        state.apply_mjai_event(ev(&format!(
            r#"{{"type":"start_kyoku","bakaze":"E","dora_marker":"2m","kyoku":1,"honba":0,
                 "kyotaku":0,"oya":0,"scores":[25000,25000,25000,25000],
                 "tehais":[{HAND},{JUNK},{JUNK},{JUNK}]}}"#
        )));
        state.apply_mjai_event(ev(r#"{"type":"tsumo","actor":0,"pai":"7p"}"#));
        state.apply_mjai_event(ev(r#"{"type":"hora","actor":0,"target":0,"pai":"7p",
                "scores":[27000,24000,25000,25000],"deltas":[2000,-1000,0,0]}"#));
        state
    }

    #[test]
    fn a_win_stops_the_engine_until_it_is_resumed() {
        let mut state = state_after_win();
        assert!(state.is_done);
        assert!(state._get_legal_actions_internal(0).is_empty());

        before_event(
            &mut state,
            true,
            &ev(r#"{"type":"tsumo","actor":1,"pai":"?"}"#),
        );
        assert!(!state.is_done);
        assert!(!state._get_legal_actions_internal(0).is_empty());
    }

    #[test]
    fn a_round_boundary_keeps_the_hand_over() {
        let mut state = state_after_win();
        before_event(&mut state, true, &ev(r#"{"type":"end_kyoku"}"#));
        assert!(state.is_done);
    }

    #[test]
    fn mid_hand_settlements_continue_the_round() {
        assert!(!ends_round(&ev(r#"{"type":"tsumo","actor":1,"pai":"5s"}"#)));
        assert!(!ends_round(&ev(
            r#"{"type":"dahai","actor":1,"pai":"5s","tsumogiri":true}"#
        )));
        assert!(!ends_round(&ev(r#"{"type":"dora","dora_marker":"3m"}"#)));
    }

    #[test]
    fn round_endings_do_not_continue_the_round() {
        assert!(ends_round(&ev(r#"{"type":"ryukyoku","deltas":[0,0,0,0]}"#)));
        assert!(ends_round(&ev(r#"{"type":"end_kyoku"}"#)));
        assert!(ends_round(&ev(r#"{"type":"end_game"}"#)));
        assert!(ends_round(&ev(
            r#"{"type":"start_kyoku","bakaze":"E","dora_marker":"2m","kyoku":2,"honba":0,
                "kyotaku":0,"oya":1,"scores":[26000,24000,25000,25000],
                "tehais":[[],[],[],[]]}"#
        )));
    }

    #[test]
    fn scores_follow_the_table() {
        let state = state_after_win();
        let scores: Vec<i32> = state.players.iter().map(|p| p.score).collect();
        assert_eq!(scores, vec![27000, 24000, 25000, 25000]);
    }

    #[test]
    fn scores_are_left_alone_without_a_settlement() {
        let mut state = state_after_win();
        state.apply_mjai_event(ev(r#"{"type":"hora","actor":2,"target":1}"#));
        state.apply_mjai_event(ev(
            r#"{"type":"hora","actor":3,"target":1,"scores":[1000,2000]}"#,
        ));

        let scores: Vec<i32> = state.players.iter().map(|p| p.score).collect();
        assert_eq!(scores, vec![27000, 24000, 25000, 25000]);
    }
}
