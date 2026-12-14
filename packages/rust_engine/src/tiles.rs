//! Tile IDs run from 0 to 135. Each group of four copies shares an index.
//! Three-player games omit 2m through 8m.

/// tile34 index (0..=33) of a raw 136-space tile id.
#[inline]
pub fn tile34(tid: u8) -> usize {
    (tid / 4) as usize
}

/// Whether a raw tile id is a red five (aka dora).
#[inline]
pub fn is_aka(tid: u8) -> bool {
    matches!(tid, 16 | 52 | 88)
}

/// tile34 positions of the three red fives: 5m=4, 5p=13, 5s=22.
pub const AKA_TILE34: [usize; 3] = [4, 13, 22];

/// Compact tile index for a raw tile id under the given player count.
/// 4-player → `tile34` (0..=33). 3-player → compact 0..=26 (`None` for 2m–8m).
#[inline]
pub fn tile_index(tid: u8, num_players: u8) -> Option<usize> {
    match (num_players, tile34(tid)) {
        (3, 1..=7) => None,
        (3, tile @ 8..) => Some(tile - 7),
        (_, tile) => Some(tile),
    }
}

/// Tile-axis width for the given player count (34 for 4p, 27 for 3p).
#[inline]
pub fn tile_dim(num_players: u8) -> usize {
    if num_players == 3 { 27 } else { 34 }
}

/// Dora tile (tile34) indicated by a dora-*indicator* tile34, for the given
/// player count. 4-player uses the standard wrap; 3-player wraps 1m↔9m for the
/// two surviving manzu and is otherwise identical.
#[inline]
pub fn next_dora_tile34(indicator34: u8, num_players: u8) -> u8 {
    match (num_players, indicator34) {
        (3, 0) => 8,
        (3, 8) => 0,
        _ => riichienv_core::types::standard_next_dora_tile(indicator34),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tile34_and_aka() {
        assert_eq!(tile34(0), 0); // 1m
        assert_eq!(tile34(16), 4); // 5m (red)
        assert_eq!(tile34(52), 13); // 5p (red)
        assert_eq!(tile34(88), 22); // 5s (red)
        assert_eq!(tile34(135), 33); // chun
        assert!(is_aka(16) && is_aka(52) && is_aka(88));
        assert!(!is_aka(17) && !is_aka(0));
    }

    #[test]
    fn compact_map_drops_manzu_2_to_8() {
        let sanma: Vec<_> = (0..34).filter_map(|tile| tile_index(tile * 4, 3)).collect();
        assert!((1..=7).all(|tile| tile_index(tile * 4, 3).is_none()));
        assert_eq!(sanma, (0..27).collect::<Vec<_>>());
    }

    #[test]
    fn dora_wrap() {
        assert_eq!(next_dora_tile34(0, 4), 1); // 1m -> 2m (4p)
        assert_eq!(next_dora_tile34(8, 4), 0); // 9m -> 1m (4p)
        assert_eq!(next_dora_tile34(0, 3), 8); // 1m -> 9m (sanma)
        assert_eq!(next_dora_tile34(8, 3), 0); // 9m -> 1m (sanma)
        assert_eq!(next_dora_tile34(30, 4), 27); // N -> E
        assert_eq!(next_dora_tile34(33, 4), 31); // chun -> haku
    }
}
