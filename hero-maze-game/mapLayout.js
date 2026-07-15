/*
 * Shared world layout — loaded by both the Node server (bot AI / collision)
 * and the browser client (rendering / player collision). Plain data + pure
 * math only, no Three.js or browser APIs, so it works unmodified in both.
 */
(function (root) {
  "use strict";

  const ARENA_RADIUS = 60;   // flat, walkable clearing around spawn
  const TERRAIN_TRANSITION = 20; // distance over which hills ramp up beyond the clearing

  const PITS = [
    { x: -38, z: 24, r: 7, depth: 2.4 },
    { x: 34, z: -42, r: 5.5, depth: 1.9 },
    { x: -10, z: -55, r: 6, depth: 2.0 }
  ];

  function noise2D(x, z) {
    return (
      Math.sin(x * 0.09 + z * 0.06) * 1.4 +
      Math.sin(x * 0.05 - z * 0.11 + 1.7) * 1.1 +
      Math.sin(x * 0.17 + z * 0.13 + 4.2) * 0.5
    );
  }

  function terrainHeight(x, z) {
    const dist = Math.hypot(x, z);
    let h = 0;
    if (dist > ARENA_RADIUS) {
      const k = Math.min(1, (dist - ARENA_RADIUS) / TERRAIN_TRANSITION);
      h = noise2D(x, z) * k * k;
    }
    for (const p of PITS) {
      const pd = Math.hypot(x - p.x, z - p.z);
      if (pd < p.r) {
        const pk = 1 - pd / p.r;
        h -= p.depth * pk * pk;
      }
    }
    return h;
  }

  // Building shell made of 4 axis-aligned wall boxes with a door gap on one side.
  function buildingWalls(cx, cz, w, d, h, doorSide, kind) {
    const t = 0.3, doorW = 2.6;
    const hw = w / 2, hd = d / 2;
    const walls = [];
    function seg(x, z, ww, dd) { walls.push({ x, z, w: ww, d: dd, h, y: 0, kind }); }

    if (doorSide === "N") {
      const half = (w - doorW) / 2;
      seg(cx - hw + half / 2, cz - hd, half, t);
      seg(cx + hw - half / 2, cz - hd, half, t);
    } else seg(cx, cz - hd, w, t);

    if (doorSide === "S") {
      const half = (w - doorW) / 2;
      seg(cx - hw + half / 2, cz + hd, half, t);
      seg(cx + hw - half / 2, cz + hd, half, t);
    } else seg(cx, cz + hd, w, t);

    if (doorSide === "W") {
      const half = (d - doorW) / 2;
      seg(cx - hw, cz - hd + half / 2, t, half);
      seg(cx - hw, cz + hd - half / 2, t, half);
    } else seg(cx - hw, cz, t, d);

    if (doorSide === "E") {
      const half = (d - doorW) / 2;
      seg(cx + hw, cz - hd + half / 2, t, half);
      seg(cx + hw, cz + hd - half / 2, t, half);
    } else seg(cx + hw, cz, t, d);

    return walls;
  }

  const WALLS = [
    ...buildingWalls(20, 16, 11, 9, 3.2, "S", "wood"),
    ...buildingWalls(-24, 12, 9, 9, 2.8, "E", "concrete"),
    ...buildingWalls(2, -32, 8, 7, 2.9, "N", "wood"),

    { x: 0, z: -10, w: 20, d: 0.6, h: 1.6, y: 0, kind: "stone" },
    { x: 25, z: -10, w: 0.6, d: 20, h: 1.6, y: 0, kind: "stone" },
    { x: 30, z: 27, w: 0.6, d: 16, h: 1.5, y: 0, kind: "stone" },

    { x: -25, z: 25, w: 20, d: 0.18, h: 1.2, y: 0, kind: "fence" },
    { x: -35, z: 15, w: 0.18, d: 20, h: 1.2, y: 0, kind: "fence" },
    { x: 10, z: 34, w: 16, d: 0.18, h: 1.2, y: 0, kind: "fence" },

    { x: 12, z: -16, w: 3, d: 3, h: 1.3, y: 0, kind: "concrete" },
    { x: -10, z: -22, w: 3, d: 3, h: 1.3, y: 0, kind: "concrete" },
    { x: -2, z: 6, w: 2.6, d: 2.6, h: 1.1, y: 0, kind: "concrete" }
  ];

  // Pure AABB collision against the wall list — shared by client movement and server bot AI.
  function collidesAt(x, z, radius, walls) {
    for (const b of walls) {
      const hw = b.w / 2, hd = b.d / 2;
      if (x + radius > b.x - hw && x - radius < b.x + hw && z + radius > b.z - hd && z - radius < b.z + hd) {
        return true;
      }
    }
    return false;
  }

  const ARENA_SPAWN = { x: 0, z: 0 };
  const NUM_BOTS = 10;
  const BOT_HP = 55;

  const MAP_LAYOUT = {
    ARENA_RADIUS, TERRAIN_TRANSITION, PITS, WALLS,
    ARENA_SPAWN, NUM_BOTS, BOT_HP,
    terrainHeight, collidesAt
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = MAP_LAYOUT;
  } else {
    root.MAP_LAYOUT = MAP_LAYOUT;
  }
})(typeof window !== "undefined" ? window : globalThis);
