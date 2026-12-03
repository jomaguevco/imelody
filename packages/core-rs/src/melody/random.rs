//! Generador con semilla (melody/random.ts, mulberry32): la misma semilla da la misma secuencia que en TS.

pub struct Rng {
    a: i32,
}

impl Rng {
    /// `seed >>> 0 || 1` de JS: la semilla se toma como entero de 32 bits sin signo (0 → 1).
    pub fn new(seed: f64) -> Rng {
        let s = to_uint32(seed);
        Rng { a: if s == 0 { 1 } else { s as i32 } }
    }

    /// Float en [0, 1).
    pub fn next(&mut self) -> f64 {
        self.a = self.a.wrapping_add(0x6d2b79f5_u32 as i32);
        let a = self.a;
        let mut t = imul(a ^ ((a as u32) >> 15) as i32, 1 | a);
        t = imul(t ^ ((t as u32) >> 7) as i32, 61 | t).wrapping_add(t) ^ t;
        // (t + imul(...)) ^ t: la suma va primero.
        ((t ^ ((t as u32) >> 14) as i32) as u32) as f64 / 4294967296.0
    }

    pub fn int(&mut self, min: i32, max: i32) -> i32 {
        (self.next() * (max - min + 1) as f64).floor() as i32 + min
    }

    pub fn pick<'a, T>(&mut self, arr: &'a [T]) -> &'a T {
        &arr[(self.next() * arr.len() as f64).floor() as usize]
    }

    pub fn weighted(&mut self, weights: &[f64]) -> usize {
        let total: f64 = weights.iter().map(|w| w.max(0.0)).sum();
        if total <= 0.0 {
            return 0;
        }
        let mut r = self.next() * total;
        for (i, w) in weights.iter().enumerate() {
            r -= w.max(0.0);
            if r < 0.0 {
                return i;
            }
        }
        weights.len() - 1
    }

    pub fn chance(&mut self, p: f64) -> bool {
        self.next() < p
    }
}

fn imul(a: i32, b: i32) -> i32 {
    a.wrapping_mul(b)
}

/// ToUint32 de JavaScript.
pub fn to_uint32(x: f64) -> u32 {
    if !x.is_finite() {
        return 0;
    }
    let t = x.trunc();
    (t.rem_euclid(4294967296.0)) as u32
}

pub fn create_rng(seed: f64) -> Rng {
    Rng::new(seed)
}
