//! Exercise claim windows through the same MJAI and decision JSON as the app.

use std::fs;
use std::path::Path;

use rust_engine::JsAkagiEngine;
use serde_json::{Value, json};

const KOKUSHI: &str = "9m 9m 1p 9p 1s 9s E S W N P F C";
const NORTH_WAIT: &str = "1p 1p 1p 2p 2p 2p 3p 3p 3p 4s 4s 4s N";
const ANKAN: &str = r#"{"type":"ankan","actor":1,"consumed":["1m","1m","1m","1m"]}"#;
const KITA: &str = r#"{"type":"kita","actor":1,"pai":"N"}"#;
const DORA: &str = r#"{"type":"dora","dora_marker":"9s"}"#;
const DRAW: &str = r#"{"type":"tsumo","actor":1,"pai":"?"}"#;

fn engine(num_players: u8, can_rob_closed_kan: bool) -> JsAkagiEngine {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join(format!("../../models/akagi{num_players}p.safetensors"));
    let weights = fs::read(path).expect("bundled weights");
    JsAkagiEngine::new(weights.into(), num_players, 0, Some(can_rob_closed_kan)).unwrap()
}

fn feed(eng: &mut JsAkagiEngine, lines: &[&str]) {
    for &line in lines {
        assert!(eng.feed_line(line.into()), "rejected event: {line}");
    }
}

fn deal(eng: &mut JsAkagiEngine, n: u8, oya: u8, hand: &str) {
    let names = &["a", "b", "c", "d"][..n as usize];
    let start = json!({"type": "start_game", "names": names, "num_players": n});
    // The bridge pads sanma scores and hands to four slots.
    let scores = if n == 3 {
        [35000, 35000, 35000, 0]
    } else {
        [25000; 4]
    };
    let hidden = ["?"; 13];
    let round = json!({
        "type": "start_kyoku", "bakaze": "E", "dora_marker": "2p", "kyoku": oya + 1,
        "honba": 0, "kyotaku": 0, "oya": oya, "scores": scores,
        "tehais": [hand.split_whitespace().collect::<Vec<_>>(), hidden, hidden, hidden]
    });
    feed(eng, &[&start.to_string(), &round.to_string()]);
}

fn expect_claim_or_pass(eng: &mut JsAkagiEngine, claim: Value) {
    let raw = eng.decide().unwrap().expect("open response window");
    let decision: Value = serde_json::from_str(&raw).unwrap();
    assert_eq!(decision["forced"], false);
    assert!(decision.get("riichi_lookahead").is_none());
    let rows = decision["candidates"].as_array().unwrap();
    assert_eq!(rows.len(), 2);
    assert!(rows.iter().any(|row| row[0] == claim), "{raw}");
    assert!(rows.iter().any(|row| row[0]["type"] == "pass"), "{raw}");
}

fn expect_ron(eng: &mut JsAkagiEngine) {
    expect_claim_or_pass(eng, json!({"type": "hora", "target": 1}));
}

#[test]
fn pon_and_pass_are_the_only_choices_on_a_pair_in_both_modes() {
    for n in [3, 4] {
        let mut eng = engine(n, true);
        deal(&mut eng, n, 1, "1p 2p 3p 4p 5p 6p 7p 8p 9p 1s 2s 9s 9s");
        feed(
            &mut eng,
            &[
                DRAW,
                r#"{"type":"dahai","actor":1,"pai":"9s","tsumogiri":true}"#,
            ],
        );
        expect_claim_or_pass(
            &mut eng,
            json!({
                "type": "pon", "target": 1, "pai": "9s", "consumed": ["9s", "9s"]
            }),
        );
    }
}

#[test]
fn closed_kan_rule_survives_reset_in_both_modes() {
    for n in [3, 4] {
        for enabled in [true, false] {
            let mut eng = engine(n, enabled);
            for _ in 0..2 {
                deal(&mut eng, n, 1, KOKUSHI);
                feed(&mut eng, &[DRAW, ANKAN, DORA]);
                if enabled {
                    expect_ron(&mut eng);
                } else {
                    assert!(eng.decide().unwrap().is_none());
                }
                feed(&mut eng, &[DRAW]);
                assert!(eng.decide().unwrap().is_none());
                eng.reset();
            }
        }
    }
}

#[test]
fn ordinary_waits_and_own_kans_do_not_offer_ron() {
    let mut eng = engine(4, true);
    deal(&mut eng, 4, 1, "2m 3m 1p 1p 1p 2p 2p 2p 3p 3p 3p 4s 4s");
    feed(&mut eng, &[DRAW, ANKAN]);
    assert!(eng.decide().unwrap().is_none());

    deal(&mut eng, 4, 0, "1m 1m 1m 1m 2p 3p 4p 5p 6p 7p 2s 3s 4s");
    feed(
        &mut eng,
        &[
            r#"{"type":"tsumo","actor":0,"pai":"5s"}"#,
            r#"{"type":"ankan","actor":0,"consumed":["1m","1m","1m","1m"]}"#,
        ],
    );
    assert!(eng.decide().unwrap().is_none());
}

fn added_kan(n: u8, discard: &str) -> JsAkagiEngine {
    let mut eng = engine(n, true);
    deal(&mut eng, n, 2, "2p 3p 4p 5p 6p 7p 2s 3s 6s 7s 8s P P");
    feed(
        &mut eng,
        &[
            r#"{"type":"tsumo","actor":2,"pai":"?"}"#,
            r#"{"type":"dahai","actor":2,"pai":"4s","tsumogiri":true}"#,
            r#"{"type":"pon","actor":1,"target":2,"pai":"4s","consumed":["4s","4s"]}"#,
            r#"{"type":"dahai","actor":1,"pai":"C","tsumogiri":false}"#,
        ],
    );
    // Our next discard clears any same-turn furiten from passing on 4s.
    for actor in 2..n {
        feed(
            &mut eng,
            &[
                &format!(r#"{{"type":"tsumo","actor":{actor},"pai":"?"}}"#),
                &format!(r#"{{"type":"dahai","actor":{actor},"pai":"E","tsumogiri":true}}"#),
            ],
        );
    }
    feed(
        &mut eng,
        &[
            &format!(r#"{{"type":"tsumo","actor":0,"pai":"{discard}"}}"#),
            &format!(r#"{{"type":"dahai","actor":0,"pai":"{discard}","tsumogiri":true}}"#),
            DRAW,
            r#"{"type":"kakan","actor":1,"pai":"4s","consumed":["4s","4s","4s"]}"#,
            DORA,
        ],
    );
    eng
}

#[test]
fn added_kan_can_be_robbed_until_the_replacement_draw() {
    for n in [3, 4] {
        let mut eng = added_kan(n, "F");
        expect_ron(&mut eng);
        feed(&mut eng, &[DRAW]);
        assert!(eng.decide().unwrap().is_none());
    }
}

#[test]
fn discarding_the_other_wait_blocks_ron_on_an_added_kan() {
    for n in [3, 4] {
        let mut eng = added_kan(n, "1s");
        assert!(eng.decide().unwrap().is_none());
    }
}

#[test]
fn dora_before_a_discard_still_allows_ron() {
    for n in [3, 4] {
        let mut eng = engine(n, true);
        deal(&mut eng, n, 1, NORTH_WAIT);
        feed(
            &mut eng,
            &[
                DRAW,
                DORA,
                r#"{"type":"dahai","actor":1,"pai":"N","tsumogiri":false}"#,
            ],
        );
        expect_ron(&mut eng);
    }
}

#[test]
fn north_extraction_uses_the_declarer_even_after_an_unrelated_discard() {
    let mut eng = engine(3, true);
    deal(&mut eng, 3, 0, NORTH_WAIT);
    feed(
        &mut eng,
        &[
            r#"{"type":"tsumo","actor":0,"pai":"C"}"#,
            r#"{"type":"dahai","actor":0,"pai":"C","tsumogiri":true}"#,
            DRAW,
            KITA,
        ],
    );
    expect_ron(&mut eng);
    feed(&mut eng, &[DRAW]);
    assert!(eng.decide().unwrap().is_none());
}

#[test]
fn north_extraction_grants_no_yaku_or_calls_and_respects_furiten() {
    let mut eng = engine(3, true);
    for hand in [
        "1p 2p 3p 4p 5p 6p 2s 3s 4s 7s 8s 9s N",
        "1p 2p 3p 4p 5p 6p 2s 3s 4s 7s 8s N N",
    ] {
        deal(&mut eng, 3, 1, hand);
        feed(&mut eng, &[DRAW, KITA]);
        assert!(eng.decide().unwrap().is_none());
    }
    deal(&mut eng, 3, 0, NORTH_WAIT);
    feed(
        &mut eng,
        &[
            r#"{"type":"tsumo","actor":0,"pai":"N"}"#,
            r#"{"type":"dahai","actor":0,"pai":"N","tsumogiri":true}"#,
            DRAW,
            KITA,
        ],
    );
    assert!(eng.decide().unwrap().is_none());
}
