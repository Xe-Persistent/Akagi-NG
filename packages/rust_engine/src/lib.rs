#![deny(clippy::all)]

#[macro_use]
extern crate napi_derive;

mod action_codec;
mod adapt;
mod engine;
mod mjai_compat;
pub mod model;
mod obs;
mod tiles;
mod xuezhan;

#[cfg(test)]
mod defaults;

use napi::bindgen_prelude::*;

#[napi(js_name = "AkagiEngine")]
pub struct JsAkagiEngine {
    inner: engine::Engine,
}

#[napi]
impl JsAkagiEngine {
    #[napi(constructor)]
    pub fn new(
        model_bytes: Buffer,
        num_players: u8,
        seat: u8,
        can_rob_closed_kan: Option<bool>,
    ) -> Result<Self> {
        let engine = engine::Engine::new(
            model_bytes.to_vec(),
            num_players,
            seat,
            can_rob_closed_kan.unwrap_or(true),
        )
        .map_err(|e| Error::from_reason(format!("Init failed: {e}")))?;
        Ok(Self { inner: engine })
    }

    #[napi]
    pub fn reset(&mut self) {
        self.inner.reset();
    }

    #[napi]
    pub fn feed_line(&mut self, line: String) -> bool {
        self.inner.feed_line(&line)
    }

    #[napi]
    pub fn decide(&mut self) -> Result<Option<String>> {
        self.inner
            .decide()
            .map_err(|e| Error::from_reason(format!("Decide failed: {e}")))?
            .map(|decision| serde_json::to_string(&decision))
            .transpose()
            .map_err(|e| Error::from_reason(format!("Serialize failed: {e}")))
    }
}
