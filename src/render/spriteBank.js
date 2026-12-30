/* ==========================================================================
   SpriteBank - 외부 이미지 없이 픽셀/도트 감성으로 베이크하는 프로시저럴 스프라이트 엔진
   - 저해상도 오프스크린 캔버스에 도트 단위로 렌더링 후 imageSmoothingEnabled = false 확대
   - 걸음(4프레임), 공격(3프레임), 대기(2프레임), 피격 하얀색 플래시 마스크 자동 생성
   ========================================================================== */

export const SpriteBank = (() => {
  const actorFrames = {}; // key -> { frames: { idle:[], walk:[], attack:[] }, white: {...}, crimson: {...}, w, h, anchorY }
  const propSprites = {}; // key -> canvas or array of canvases
  const decorPropSprites = {}; // key -> array of prebaked ground decor stamps
  const cliffSprites = {}; // key -> prebaked 2.5D cliff stamp
  const classPortraitSprites = {}; // classId -> 48x48 procedural bust portrait canvas
  const tacticalFormSprites = {}; // formId -> { frames, white, crimson, portrait, w, h, scale, hudOffsetY }
  const tileSprites = {}; // type_variant -> canvas
  const contactShadowSprites = {}; // tier -> prebaked contact shadow stamp canvas
  const iconCache = {};   // iconType -> canvas
  let initialized = false;

  const LEGACY_ACTOR_MAP = {
    hell_skeleton_lord: 'ember_tomb_lord',
    poly_death_lord: 'poly_oblivion_knight',
    npc_merchant: 'npc_dora'
  };

  function makeCanvas(w, h) {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    return { c, ctx };
  }

  function px(ctx, x, y, w, h, color) {
    ctx.fillStyle = color;
    ctx.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
  }

  // 피격 시 아이보리/크림슨 플래시 연출용 실루엣 마스크 생성
  function makeTintedSilhouette(srcCanvas, fillHex = '#fff7d6') {
    const { c, ctx } = makeCanvas(srcCanvas.width, srcCanvas.height);
    ctx.drawImage(srcCanvas, 0, 0);
    if ('globalCompositeOperation' in ctx) {
      ctx.globalCompositeOperation = 'source-in';
      ctx.fillStyle = fillHex;
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.globalCompositeOperation = 'source-over';
    }
    return c;
  }

  function makeWhiteSilhouette(srcCanvas) {
    return makeTintedSilhouette(srcCanvas, '#fff7d6');
  }

  // 오프스크린 다층 반투명 다크 타원 접지 그림자(Contact Shadow) 베이킹
  function bakeContactShadowStamp(halfW, halfH) {
    const W = halfW * 2 + 4;
    const H = halfH * 2 + 4;
    const { c, ctx } = makeCanvas(W, H);
    const cx = W * 0.5;
    const cy = H * 0.5;

    for (let y = 0; y < H; y += 2) {
      for (let x = 0; x < W; x += 2) {
        const nx = (x + 1 - cx) / Math.max(1, halfW);
        const ny = (y + 1 - cy) / Math.max(1, halfH);
        const r2 = nx * nx + ny * ny;
        if (r2 > 1.0) continue;
        if (r2 <= 0.34) {
          ctx.globalAlpha = 0.72;
          px(ctx, x, y, 2, 2, '#090b08');
        } else if (r2 <= 0.68) {
          ctx.globalAlpha = 0.5;
          px(ctx, x, y, 2, 2, '#141816');
        } else {
          ctx.globalAlpha = 0.26;
          px(ctx, x, y, 2, 2, '#1f2428');
        }
      }
    }
    ctx.globalAlpha = 1;
    return c;
  }

  function bakeAllContactShadows() {
    contactShadowSprites.companion = bakeContactShadowStamp(11, 5);
    contactShadowSprites.small = bakeContactShadowStamp(16, 8);
    contactShadowSprites.standard = bakeContactShadowStamp(20, 10);
    contactShadowSprites.large = bakeContactShadowStamp(25, 12);
    contactShadowSprites.boss = bakeContactShadowStamp(35, 17);
  }

  // ==========================================================================
  // 1. 아이소메트릭 다층 바닥 타일 스탬프 (64 x 32 · 4종 변형 시드로 격자 경계 완화)
  // ==========================================================================
  function bakeDiamondTile(baseColors, speckColors, crackColor, mossColor, variantSeed) {
    const W = 64;
    const H = 32;
    const { c, ctx } = makeCanvas(W, H);
    let seed = variantSeed * 7919 + 12345;
    const rnd = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed / 0x7fffffff;
    };

    // 1층: 2px 도트 단위로 다이아몬드 내부 채우기 + 미세 돌결·모래 입자
    for (let y = 0; y < H; y += 2) {
      const dy = Math.abs(y + 1 - H / 2) / (H / 2);
      const halfW = Math.floor((1 - dy) * (W / 2));
      const startX = W / 2 - halfW;
      const endX = W / 2 + halfW;
      for (let x = startX; x < endX; x += 2) {
        const col = baseColors[Math.floor(rnd() * baseColors.length)];
        px(ctx, x, y, 2, 2, col);
        if (rnd() < 0.16 && speckColors.length) {
          px(ctx, x, y, 2, 1, speckColors[Math.floor(rnd() * speckColors.length)]);
        }
      }
    }

    // 2층: 유기적인 이끼·모래 패치 클러스터 (타일 격자 경계를 자연스럽게 허묾)
    if (mossColor) {
      const patchCount = 2 + (variantSeed % 2);
      for (let p = 0; p < patchCount; p += 1) {
        const cx = 18 + Math.floor(rnd() * 28);
        const cy = 9 + Math.floor(rnd() * 14);
        px(ctx, cx, cy, 4, 2, mossColor);
        if (rnd() < 0.65) px(ctx, cx + 2, cy + 1, 3, 2, mossColor);
      }
    }

    // 3층: 미세 석판/토양 균열 헤어라인 (강한 격자 테두리 대신 자연 균열선)
    if (crackColor) {
      const startX = 20 + (variantSeed % 4) * 5;
      const startY = 10 + ((variantSeed * 3) % 7);
      for (let s = 0; s < 5; s += 1) {
        const ox = startX + s * 2;
        const oy = startY + ((s + variantSeed) % 2);
        px(ctx, ox, oy, 2, 1, crackColor);
      }
    }

    return c;
  }

  function bakeAllTiles() {
    // 0: 다크 판타지 야외 토양·이끼 바닥 (4종 변형)
    for (let v = 0; v < 4; v += 1) {
      tileSprites[`0_${v}`] = bakeDiamondTile(
        ['#182515', '#1b2817', '#152012', '#1f2d1a'],
        ['#283b22', '#11190f', '#2c3626', '#332b20'],
        'rgba(9, 11, 8, 0.42)',
        v % 2 === 0 ? '#24381f' : '#2a241b',
        10 + v
      );
      // 협곡·지하 미궁 암석 바닥 테마 (valley_ruins)
      tileSprites[`valley_0_${v}`] = bakeDiamondTile(
        ['#212529', '#1c2024', '#262b30', '#181c20'],
        ['#343a40', '#131619', '#2e2922'],
        'rgba(9, 11, 8, 0.5)',
        v % 2 === 0 ? '#2b3028' : '#2e261f',
        110 + v
      );
      // 업화 벌판·심연 제단 화산재 암석 테마 (hellfire_waste)
      tileSprites[`hellfire_0_${v}`] = bakeDiamondTile(
        ['#211816', '#1b1312', '#281d1a', '#17100f'],
        ['#3b2620', '#120c0b', '#4a2518'],
        'rgba(10, 7, 7, 0.55)',
        v === 1 ? '#451f18' : '#2b201c',
        210 + v
      );
      // [Phase C12] 검은 비늘 협곡 현무암 바닥·돌계단 도로 테마 (basalt_canyon)
      tileSprites[`basalt_0_${v}`] = bakeDiamondTile(
        ['#181b1f', '#14171b', '#1e2228', '#111418'],
        ['#2c323b', '#0d0f12', '#353a42', '#3a2420'],
        'rgba(9, 11, 8, 0.62)',
        v === 2 ? '#29211d' : '#1f2428',
        310 + v
      );
      tileSprites[`basalt_2_${v}`] = bakeDiamondTile(
        ['#282b30', '#23262b', '#2f333a', '#1e2126'],
        ['#454b54', '#16181c', '#535b63'],
        'rgba(9, 11, 8, 0.55)',
        '#353a3f',
        330 + v
      );
      // [Phase C12] 잿빛 고룡의 둥지 흑요석·용암 실금 바닥 테마 (volcanic_lair)
      const volcBase = bakeDiamondTile(
        ['#161215', '#120e11', '#1c161a', '#0f0c0e'],
        ['#2d2226', '#0a0709', '#4a1d19'],
        'rgba(9, 5, 7, 0.68)',
        v % 2 === 0 ? '#3a1614' : null,
        410 + v
      );
      if (v === 1 || v === 3) {
        const vCtx = volcBase.getContext('2d');
        px(vCtx, 22 + v * 2, 14, 12, 1, '#7a1c1c');
        px(vCtx, 25 + v * 2, 15, 7, 1, '#d95b16');
      }
      tileSprites[`volcanic_0_${v}`] = volcBase;

      const volcEmber = bakeDiamondTile(
        ['#1d1316', '#181013', '#23161a', '#140d10'],
        ['#521d1b', '#7a1c1c', '#351c20'],
        'rgba(10, 5, 6, 0.7)',
        '#4a1816',
        430 + v
      );
      const eCtx = volcEmber.getContext('2d');
      px(eCtx, 18 + (v % 2) * 4, 15, 16, 2, '#7a1c1c');
      px(eCtx, 21 + (v % 2) * 4, 15, 10, 1, '#d95b16');
      px(eCtx, 24 + (v % 2) * 4, 15, 4, 1, '#f2992e');
      tileSprites[`volcanic_3_${v}`] = volcEmber;
    }

    // 1: 거점 광장·제단 고대 석판 바닥 (4종 변형)
    for (let v = 0; v < 4; v += 1) {
      const tile = bakeDiamondTile(
        ['#33373b', '#2d3135', '#3a3e43', '#292c30'],
        ['#494e54', '#1f2226', '#363b32'],
        'rgba(15, 17, 20, 0.52)',
        v === 2 ? '#2b3628' : null,
        30 + v
      );
      const ctx = tile.getContext('2d');
      if (v % 2 === 0) {
        px(ctx, 20, 15, 22, 1, 'rgba(20, 22, 25, 0.65)');
      } else {
        px(ctx, 31, 9, 1, 14, 'rgba(20, 22, 25, 0.6)');
      }
      tileSprites[`1_${v}`] = tile;
    }

    // 2: 풍화된 고대 흙길·돌길 (4종 변형)
    for (let v = 0; v < 4; v += 1) {
      tileSprites[`2_${v}`] = bakeDiamondTile(
        ['#2c231a', '#261e16', '#33281e', '#231b14'],
        ['#423426', '#1a140e', '#4d4337'],
        'rgba(14, 10, 7, 0.45)',
        '#382d21',
        50 + v
      );
    }

    // 3: 보스·성소 고대 제단 균열 석판 (4종 변형)
    for (let v = 0; v < 4; v += 1) {
      tileSprites[`3_${v}`] = bakeDiamondTile(
        ['#271d22', '#2e2128', '#20171c', '#2a1f25'],
        ['#52242d', '#3d2c35', '#613328'],
        'rgba(11, 6, 9, 0.62)',
        v % 2 === 0 ? '#3b232b' : null,
        70 + v
      );
    }
  }

  // ==========================================================================
  // 1-B. 2.5D 절벽 단차 스탬프 (cliff_front · cliff_ridge · cliff_edge) 오프스크린 베이킹
  // ==========================================================================
  function bakeCliffStamps() {
    // 전면 절벽 암벽 (cliff_front): 상단 밝은 석재 능선 -> 수직 암벽 균열 명암 -> 남쪽 바닥 드리움 그림자
    for (let v = 0; v < 4; v += 1) {
      const W = 64;
      const H = 54;
      const { c, ctx } = makeCanvas(W, H);

      // 남쪽 바닥에 드리워지는 반투명 절벽 그림자 (Drop Shadow)
      ctx.fillStyle = 'rgba(9, 11, 8, 0.46)';
      for (let sy = 32; sy < 46; sy += 2) {
        const shrink = Math.floor((sy - 32) * 1.3);
        px(ctx, 10 + shrink, sy, Math.max(8, 44 - shrink * 2), 2, 'rgba(9, 11, 8, 0.44)');
      }
      px(ctx, 16, 46, 32, 4, 'rgba(9, 11, 8, 0.22)');

      // 수직 암벽 본체 (다크 점판암·흑요석 단층 명암)
      for (let x = 8; x < 56; x += 2) {
        const distMid = Math.abs(x - 31) / 24;
        const topY = Math.round(6 + distMid * 9);
        const wallH = Math.max(12, 22 - Math.round(distMid * 5));
        const shade =
          x < 24 ? '#2b3036' : x < 38 ? '#1f2428' : '#141816';
        px(ctx, x, topY + 3, 2, wallH, '#090b08');
        px(ctx, x, topY + 2, 2, wallH - 2, shade);
        // 수직 균열 디테일
        if ((x + v * 6) % 10 === 0) {
          px(ctx, x, topY + 5, 1, Math.max(6, wallH - 7), '#090b08');
        } else if ((x + v * 4) % 8 === 0) {
          px(ctx, x, topY + 4, 2, 4, '#353a3f');
        }
        // 상단 밝은 석재 능선 하이라이트 (Ridge Crest)
        px(ctx, x, topY, 2, 2, x < 34 ? '#9aa6b5' : '#6e7885');
        px(ctx, x, topY + 2, 2, 2, '#535b63');
      }

      cliffSprites[`cliff_front_${v}`] = c;
    }

    // 상단 능선 하이라이트 (cliff_ridge)
    for (let v = 0; v < 2; v += 1) {
      const { c, ctx } = makeCanvas(64, 34);
      for (let i = 0; i < 15; i += 1) {
        const lx = 30 - i * 2;
        const rx = 32 + i * 2;
        const y = 3 + i;
        px(ctx, lx, y, 3, 2, '#6e7885');
        px(ctx, lx, y + 2, 3, 2, '#1f2428');
        px(ctx, rx, y, 3, 2, '#535b63');
        px(ctx, rx, y + 2, 3, 2, '#141816');
      }
      if (v === 1) {
        px(ctx, 26, 7, 10, 2, '#9aa6b5');
      }
      cliffSprites[`cliff_ridge_${v}`] = c;
    }

    // 동·서 측면 암벽 음영 (cliff_edge_w / cliff_edge_e)
    for (const side of ['w', 'e']) {
      for (let v = 0; v < 2; v += 1) {
        const { c, ctx } = makeCanvas(64, 42);
        const isWest = side === 'w';
        for (let i = 0; i < 14; i += 1) {
          const x = isWest ? 10 + i * 2 : 50 - i * 2;
          const y = 8 + Math.floor(i * 0.9);
          px(ctx, x, y, 4, 14, '#090b08');
          px(ctx, x + 1, y + 1, 3, 11, isWest ? '#2a3036' : '#181c20');
          px(ctx, x + 1, y, 2, 2, isWest ? '#6e7885' : '#535b63');
        }
        px(ctx, isWest ? 6 : 36, 24, 20, 6, 'rgba(9, 11, 8, 0.34)');
        cliffSprites[`cliff_edge_${side}_${v}`] = c;
      }
    }
  }

  // ==========================================================================
  // 1-C. 비충돌 지면 환경 프롭 스탬프 (1px 어두운 외곽선 + 접지 그림자 포함)
  // ==========================================================================
  function bakeGroundDecorStamps() {
    const outline = '#090b08';

    // 1) ruin_pillar: 무너진 석조 아치/기둥 잔해 (지면 레이어용)
    decorPropSprites.ruin_pillar = [0, 1].map((v) => {
      const { c, ctx } = makeCanvas(40, 28);
      px(ctx, 6, 17, 28, 7, 'rgba(9, 11, 8, 0.44)');
      px(ctx, 7, 11, 25, 10, outline);
      px(ctx, 8, 12, 23, 8, '#353a3f');
      px(ctx, 9, 12, 20, 3, '#6e7885');
      px(ctx, 11, 15, 17, 2, '#535b63');
      // 부러진 단면 및 홈
      px(ctx, 15 + v * 3, 12, 2, 8, outline);
      px(ctx, 23, 13, 2, 6, '#1f2428');
      if (v === 0) {
        px(ctx, 10, 17, 5, 2, '#283f22');
      }
      return { canvas: c, anchorY: 20, scale: 1.7 };
    });

    // 2) beast_skull: 거대 괴수 두개골 잔해
    decorPropSprites.beast_skull = [0, 1].map((v) => {
      const { c, ctx } = makeCanvas(34, 26);
      px(ctx, 6, 16, 22, 6, 'rgba(9, 11, 8, 0.45)');
      // 뿔 실루엣 & 1px 다크 외곽선
      px(ctx, 4, 7, 7, 5, outline);
      px(ctx, 23, 7, 7, 5, outline);
      px(ctx, 5, 8, 5, 3, '#9e8c72');
      px(ctx, 24, 8, 5, 3, '#85755e');
      // 두개골 본체
      px(ctx, 9, 7, 16, 13, outline);
      px(ctx, 10, 8, 14, 11, '#d8ceb8');
      px(ctx, 11, 8, 11, 4, '#efe7d6');
      // 안와(눈구멍) & 비강 암부
      px(ctx, 12, 12, 3, 3, outline);
      px(ctx, 19, 12, 3, 3, outline);
      px(ctx, 16, 15, 2, 3, '#241b14');
      if (v === 1) {
        px(ctx, 15, 9, 1, 5, '#4a2c1d');
      }
      return { canvas: c, anchorY: 19, scale: 1.65 };
    });

    // 3) bone_scatter: 흩어진 고대 백골·갈비뼈 더미
    decorPropSprites.bone_scatter = [0, 1].map((v) => {
      const { c, ctx } = makeCanvas(32, 22);
      px(ctx, 5, 13, 22, 5, 'rgba(9, 11, 8, 0.38)');
      // 뼈다귀 조각 3개 + 1px 외곽선
      px(ctx, 6, 9, 12, 4, outline);
      px(ctx, 7, 10, 10, 2, '#e6dec8');
      px(ctx, 14, 12, 12, 4, outline);
      px(ctx, 15, 13, 10, 2, '#cfc5ad');
      px(ctx, 10 + v * 2, 6, 7, 5, outline);
      px(ctx, 11 + v * 2, 7, 5, 3, '#dfd6bf');
      px(ctx, 12 + v * 2, 8, 1, 1, outline);
      return { canvas: c, anchorY: 15, scale: 1.6 };
    });

    // 4) cracked_slab: 균열 바위·고대 돌계단 석판 질감
    decorPropSprites.cracked_slab = [0, 1].map((v) => {
      const { c, ctx } = makeCanvas(38, 24);
      px(ctx, 5, 14, 28, 6, 'rgba(9, 11, 8, 0.36)');
      px(ctx, 6, 8, 26, 10, outline);
      px(ctx, 7, 9, 24, 8, '#353a3f');
      px(ctx, 8, 9, 22, 2, '#535b63');
      // 번개형 균열선
      px(ctx, 13 + v * 3, 10, 2, 4, outline);
      px(ctx, 15 + v * 3, 13, 4, 2, outline);
      px(ctx, 19 + v * 2, 14, 2, 3, outline);
      return { canvas: c, anchorY: 16, scale: 1.65 };
    });

    // 5) dry_shrub: 메마른 황무지 가시 수풀
    decorPropSprites.dry_shrub = [0, 1].map((v) => {
      const { c, ctx } = makeCanvas(28, 22);
      px(ctx, 6, 15, 16, 4, 'rgba(9, 11, 8, 0.35)');
      px(ctx, 12, 11, 4, 6, outline);
      px(ctx, 7, 8, 14, 7, outline);
      px(ctx, 8, 9, 12, 5, v === 0 ? '#4a3723' : '#323d22');
      px(ctx, 10, 7, 8, 3, v === 0 ? '#6b5033' : '#44542e');
      return { canvas: c, anchorY: 17, scale: 1.55 };
    });

    // 6) extinguished_brazier: 꺼져가는 지하 미궁 화로 잔해
    decorPropSprites.extinguished_brazier = [0, 1].map((v) => {
      const { c, ctx } = makeCanvas(28, 24);
      px(ctx, 5, 16, 18, 5, 'rgba(9, 11, 8, 0.44)');
      px(ctx, 7, 9, 14, 10, outline);
      px(ctx, 8, 10, 12, 8, '#2b3036');
      px(ctx, 9, 10, 10, 3, '#1f2428');
      px(ctx, 11, 11, 6, 2, v === 0 ? '#7a1c1c' : '#535b63');
      if (v === 0) px(ctx, 13, 11, 2, 1, '#d95b16');
      return { canvas: c, anchorY: 18, scale: 1.6 };
    });

    // 7) paved_emblem: 마을·성소 정돈된 석조 보도블록 문양
    decorPropSprites.paved_emblem = [0, 1].map((v) => {
      const { c, ctx } = makeCanvas(36, 20);
      px(ctx, 6, 5, 24, 10, outline);
      px(ctx, 7, 6, 22, 8, '#353a3f');
      px(ctx, 10, 7, 16, 6, '#535b63');
      px(ctx, 15, 8, 6, 4, v === 0 ? '#b8861b' : '#6e7885');
      return { canvas: c, anchorY: 12, scale: 1.6 };
    });

    // 8) rune_boundary_stone: 고대 룬 경계석
    decorPropSprites.rune_boundary_stone = [0, 1].map((v) => {
      const { c, ctx } = makeCanvas(24, 26);
      px(ctx, 4, 18, 16, 5, 'rgba(9, 11, 8, 0.42)');
      px(ctx, 6, 6, 12, 15, outline);
      px(ctx, 7, 7, 10, 13, '#353a3f');
      px(ctx, 8, 7, 4, 12, '#535b63');
      px(ctx, 11, 10, 2, 6, v === 0 ? '#3b82f6' : '#f2c94c');
      return { canvas: c, anchorY: 20, scale: 1.55 };
    });

    // 9) [Phase C12] wyrm_fossil_rib: 검은 비늘 협곡 거대 고룡 갈비뼈 화석 지면 프롭
    decorPropSprites.wyrm_fossil_rib = [0, 1].map((v) => {
      const { c, ctx } = makeCanvas(44, 30);
      px(ctx, 6, 20, 32, 6, 'rgba(9, 11, 8, 0.48)');
      for (let i = 0; i < 3; i += 1) {
        const rx = 9 + i * 9 + v;
        px(ctx, rx, 7 + i, 5, 15 - i, outline);
        px(ctx, rx + 1, 8 + i, 3, 13 - i, '#d8ceb8');
        px(ctx, rx + 1, 8 + i, 2, 5, '#efe7d6');
      }
      px(ctx, 8, 19, 28, 4, outline);
      px(ctx, 9, 20, 26, 2, '#9e8c72');
      return { canvas: c, anchorY: 23, scale: 1.7 };
    });

    // 10) [Phase C12] basalt_cracked_slab: 현무암 협곡 메마른 균열 바닥 석판
    decorPropSprites.basalt_cracked_slab = [0, 1].map((v) => {
      const { c, ctx } = makeCanvas(40, 24);
      px(ctx, 4, 14, 32, 6, 'rgba(9, 11, 8, 0.42)');
      px(ctx, 5, 8, 30, 10, outline);
      px(ctx, 6, 9, 28, 8, '#1f2428');
      px(ctx, 7, 9, 26, 2, '#353a3f');
      px(ctx, 13 + v * 3, 10, 2, 5, outline);
      px(ctx, 15 + v * 3, 13, 6, 2, outline);
      px(ctx, 22, 11, 2, 5, '#090b08');
      return { canvas: c, anchorY: 16, scale: 1.65 };
    });

    // 11) [Phase C12] canyon_stone_step: 협곡 돌계단 슬래브
    decorPropSprites.canyon_stone_step = [0, 1].map((v) => {
      const { c, ctx } = makeCanvas(40, 26);
      px(ctx, 5, 17, 30, 5, 'rgba(9, 11, 8, 0.44)');
      px(ctx, 6, 13, 28, 7, outline);
      px(ctx, 7, 14, 26, 5, '#2b3036');
      px(ctx, 8, 9, 24, 6, outline);
      px(ctx, 9, 10, 22, 4, '#3f464e');
      px(ctx, 10, 10, 18, 2, v === 0 ? '#535b63' : '#6e7885');
      return { canvas: c, anchorY: 18, scale: 1.65 };
    });

    // 12) [Phase C12] ember_fissure: 잿빛 고룡의 둥지 용암 실금 데코 타일
    decorPropSprites.ember_fissure = [0, 1].map((v) => {
      const { c, ctx } = makeCanvas(42, 24);
      px(ctx, 6, 10, 30, 7, outline);
      px(ctx, 8, 11, 26, 5, '#3a1414');
      px(ctx, 10 + v * 2, 12, 20, 3, '#7a1c1c');
      px(ctx, 12 + v * 2, 13, 15, 2, '#d95b16');
      px(ctx, 15 + v * 3, 13, 8, 1, '#f2992e');
      px(ctx, 18 + v * 2, 13, 3, 1, '#fff7d6');
      return { canvas: c, anchorY: 14, scale: 1.7 };
    });

    // 13) [Phase C12] charred_pillar_ruin: 그을린 고대 화산 석주 잔해
    decorPropSprites.charred_pillar_ruin = [0, 1].map((v) => {
      const { c, ctx } = makeCanvas(38, 28);
      px(ctx, 5, 18, 28, 6, 'rgba(9, 11, 8, 0.5)');
      px(ctx, 7, 10, 24, 11, outline);
      px(ctx, 8, 11, 22, 9, '#1f1b1d');
      px(ctx, 9, 11, 18, 3, '#3b3336');
      px(ctx, 14 + v * 3, 13, 6, 2, '#7a1c1c');
      px(ctx, 16 + v * 3, 13, 3, 1, '#d95b16');
      return { canvas: c, anchorY: 20, scale: 1.7 };
    });
  }

  // ==========================================================================
  // 1-D. 4클래스 고유 다크 판타지 초상화 (48 x 48 오프스크린 베이킹 · 파티창/프로필용)
  // ==========================================================================
  function bakeClassPortraits() {
    const specs = [
      { id: 'knight', bgTop: '#2b241d', bgBot: '#120f0c', rim: '#c9a86a' },
      { id: 'elf', bgTop: '#1b281d', bgBot: '#0d140e', rim: '#8c734b' },
      { id: 'wizard', bgTop: '#21192e', bgBot: '#0d0a14', rim: '#9b7bc7' },
      { id: 'dark', bgTop: '#26171a', bgBot: '#0c090a', rim: '#a34848' }
    ];

    for (const sp of specs) {
      const { c, ctx } = makeCanvas(48, 48);
      // 배경 석재·암부 그라데이션 도트
      px(ctx, 0, 0, 48, 48, '#090b08');
      px(ctx, 1, 1, 46, 23, sp.bgTop);
      px(ctx, 1, 24, 46, 23, sp.bgBot);

      if (sp.id === 'knight') {
        // 철갑기사: 중갑 견갑 + 강철 바이저 투구 + 진홍 깃장식
        px(ctx, 6, 31, 36, 15, '#1f2428');
        px(ctx, 8, 32, 32, 13, '#6e7885');
        px(ctx, 10, 33, 12, 5, '#9aa6b5');
        px(ctx, 18, 35, 12, 3, '#c9a86a');
        // 붉은 투구 깃
        px(ctx, 20, 4, 9, 7, '#7a1c1c');
        px(ctx, 22, 3, 6, 5, '#c9302c');
        // 철제 투구 본체
        px(ctx, 12, 9, 24, 23, '#090b08');
        px(ctx, 13, 10, 22, 21, '#6e7885');
        px(ctx, 15, 11, 14, 9, '#9aa6b5');
        px(ctx, 17, 12, 8, 4, '#cfd8e3');
        // T자 바이저 슬릿 & 황동 코받이
        px(ctx, 15, 19, 18, 4, '#090b08');
        px(ctx, 22, 16, 4, 12, '#c9a86a');
        px(ctx, 17, 20, 4, 2, '#fff7d6');
        px(ctx, 27, 20, 4, 2, '#fff7d6');
      } else if (sp.id === 'elf') {
        // 숲의 엘프: 숲빛 후드 + 금발 머리결 + 에메랄드 서클릿 + 장궁 실루엣
        // 등 뒤 장궁
        px(ctx, 36, 6, 3, 36, '#78492e');
        px(ctx, 38, 8, 2, 32, '#a66d46');
        px(ctx, 34, 8, 1, 30, '#e6dec8');
        // 망토 & 후드 어깨
        px(ctx, 7, 31, 32, 15, '#182615');
        px(ctx, 9, 32, 28, 13, '#283f22');
        px(ctx, 19, 33, 8, 5, '#c9a86a');
        // 녹색 후드 & 금발 머리카락
        px(ctx, 11, 7, 25, 24, '#182615');
        px(ctx, 13, 9, 21, 12, '#283f22');
        px(ctx, 13, 13, 5, 17, '#f2c94c');
        px(ctx, 29, 13, 5, 17, '#b8861b');
        // 얼굴 & 서클릿
        px(ctx, 16, 14, 15, 15, '#d6ab88');
        px(ctx, 15, 13, 17, 3, '#c9a86a');
        px(ctx, 22, 12, 3, 4, '#22c55e');
        px(ctx, 18, 19, 3, 2, '#1f2428');
        px(ctx, 26, 19, 3, 2, '#1f2428');
      } else if (sp.id === 'wizard') {
        // 흑마법사: 심연 비전 로브 후드 + 암흑 얼굴 그늘 + 푸른·보라 비전 안광
        // 지팡이 보주 실루엣
        px(ctx, 37, 10, 6, 6, '#7c3aed');
        px(ctx, 39, 11, 2, 2, '#fff7d6');
        px(ctx, 39, 16, 2, 28, '#4a2c1d');
        // 비전 로브 어깨
        px(ctx, 6, 31, 34, 15, '#1d1530');
        px(ctx, 8, 32, 30, 13, '#2d3554');
        px(ctx, 19, 32, 8, 13, '#b8861b');
        // 깊은 마도사 후드
        px(ctx, 10, 5, 26, 27, '#141024');
        px(ctx, 12, 7, 22, 24, '#2d3554');
        px(ctx, 15, 13, 16, 16, '#090b08');
        // 빛나는 비전 안광
        px(ctx, 17, 19, 4, 3, '#3b82f6');
        px(ctx, 25, 19, 4, 3, '#3b82f6');
        px(ctx, 18, 20, 2, 1, '#fff7d6');
        px(ctx, 26, 20, 2, 1, '#fff7d6');
      } else {
        // 그림자 암살자: 암흑 두건·진홍 복면 + 금빛 예리한 안광 + 쌍검 실루엣
        px(ctx, 7, 7, 3, 16, '#6e7885');
        px(ctx, 38, 7, 3, 16, '#9aa6b5');
        px(ctx, 6, 31, 36, 15, '#141816');
        px(ctx, 9, 32, 30, 13, '#1f2428');
        px(ctx, 15, 33, 18, 4, '#7a1c1c');
        // 두건 & 암흑 복면
        px(ctx, 12, 8, 24, 24, '#090b08');
        px(ctx, 13, 9, 22, 13, '#1f2428');
        px(ctx, 14, 17, 20, 6, '#9e7458');
        px(ctx, 13, 21, 22, 10, '#7a1c1c');
        px(ctx, 15, 22, 18, 6, '#4a1216');
        // 날카로운 금빛 안광
        px(ctx, 16, 18, 5, 2, '#f2c94c');
        px(ctx, 27, 18, 5, 2, '#f2c94c');
        px(ctx, 18, 18, 2, 2, '#fff7d6');
        px(ctx, 28, 18, 2, 2, '#fff7d6');
      }

      // 앤틱 금속 테두리 베젤
      px(ctx, 0, 0, 48, 1, sp.rim);
      px(ctx, 0, 47, 48, 1, '#4a3b24');
      px(ctx, 0, 0, 1, 48, sp.rim);
      px(ctx, 47, 0, 1, 48, '#4a3b24');

      classPortraitSprites[sp.id] = c;
    }
  }

  // ==========================================================================
  // 2. 캐릭터 / 변신 / 몬스터 / NPC 도트 프레임 베이킹
  // ==========================================================================
  function drawHumanoidPixelFrame(ctx, cfg, pose, stepIdx) {
    // 기준 도트 캔버스: 40 x 44 (보스는 별도 대형 함수)
    const cx = 19;
    const baseY = 38;

    // 걸음 보폭 및 상체 상하 바운스 계산
    let legL = 0;
    let legR = 0;
    let bobY = 0;
    if (pose === 'walk') {
      const cycle = [
        { l: -2, r: 2, b: -1 },
        { l: 0, r: 0, b: 0 },
        { l: 2, r: -2, b: -1 },
        { l: 0, r: 0, b: 0 }
      ][stepIdx % 4];
      legL = cycle.l;
      legR = cycle.r;
      bobY = cycle.b;
    } else if (pose === 'idle') {
      bobY = stepIdx % 2 === 1 ? -1 : 0;
    } else if (pose === 'attack') {
      legL = -1;
      legR = 2;
      bobY = stepIdx === 1 ? 1 : 0;
    }

    // 1) 등 뒤 망토 (있을 경우 먼저 그림)
    if (cfg.capeColor) {
      const capeSwing = pose === 'walk' ? (stepIdx % 2 === 0 ? -2 : -1) : (pose === 'attack' ? -3 : -1);
      px(ctx, cx - 7 + capeSwing, baseY - 21 + bobY, 9, 14, cfg.capeDark || '#3b0d0d');
      px(ctx, cx - 6 + capeSwing, baseY - 21 + bobY, 7, 12, cfg.capeColor);
    }

    // 2) 두 다리 & 부츠 (걸음 애니메이션 뚜렷하게)
    px(ctx, cx - 4 + legL, baseY - 8, 3, 5, cfg.legColor || '#2c2b30');
    px(ctx, cx + 1 + legR, baseY - 8, 3, 5, cfg.legColor || '#2c2b30');
    // 부츠
    px(ctx, cx - 4 + legL, baseY - 3, 4, 3, cfg.bootColor || '#1b1714');
    px(ctx, cx + 1 + legR, baseY - 3, 4, 3, cfg.bootColor || '#1b1714');

    // 3) 몸통 갑옷 / 로브 / 해골 갈비뼈
    const torsoY = baseY - 20 + bobY;
    if (cfg.isSkeleton) {
      // 해골 척추 & 갈비뼈 도트
      px(ctx, cx - 1, torsoY + 1, 3, 11, '#c8c2b4');
      px(ctx, cx - 4, torsoY + 2, 9, 2, '#e5e0d5');
      px(ctx, cx - 4, torsoY + 5, 9, 2, '#d8d2c5');
      px(ctx, cx - 3, torsoY + 8, 7, 2, '#bfb8a8');
      if (cfg.armorOverlay) {
        px(ctx, cx - 5, torsoY + 1, 11, 5, cfg.armorOverlay);
        px(ctx, cx - 2, torsoY + 2, 5, 3, cfg.trimColor || '#cfa863');
      }
    } else {
      px(ctx, cx - 5, torsoY, 11, 12, cfg.armorDark);
      px(ctx, cx - 4, torsoY + 1, 9, 10, cfg.armorMain);
      // 갑옷 흉갑 하이라이트 & 벨트
      if (cfg.trimColor) {
        px(ctx, cx - 3, torsoY + 2, 7, 2, cfg.trimColor);
        px(ctx, cx - 5, torsoY + 9, 11, 2, '#1f1812');
        px(ctx, cx - 1, torsoY + 9, 3, 2, cfg.trimColor);
      }
      // 로브 하단 자락
      if (cfg.isRobe) {
        px(ctx, cx - 5, torsoY + 10, 11, 6, cfg.armorDark);
        px(ctx, cx - 3, torsoY + 10, 7, 6, cfg.armorMain);
      }
    }

    // 어깨 견갑 (Pauldrons)
    if (cfg.pauldronColor) {
      px(ctx, cx - 7, torsoY, 3, 4, cfg.pauldronColor);
      px(ctx, cx + 5, torsoY, 3, 4, cfg.pauldronColor);
    }

    // 4) 머리 & 투구 / 두건 / 왕관
    const headY = torsoY - 9;
    px(ctx, cx - 4, headY + 1, 9, 8, cfg.skinColor || '#dfb995');

    if (cfg.helmType === 'knight_helm') {
      px(ctx, cx - 5, headY, 11, 9, '#7a828c');
      px(ctx, cx - 4, headY + 1, 9, 7, '#adb6c2');
      px(ctx, cx - 3, headY + 4, 7, 2, '#141619'); // 바이저 슬릿
      // 투구 뿔/깃 장식
      px(ctx, cx - 6, headY - 2, 2, 3, '#d6cfc2');
      px(ctx, cx + 5, headY - 2, 2, 3, '#d6cfc2');
      px(ctx, cx - 1, headY - 2, 3, 2, cfg.plumeColor || '#b91c1c');
    } else if (cfg.helmType === 'red_helm') {
      px(ctx, cx - 5, headY, 11, 9, '#7f1d1d');
      px(ctx, cx - 4, headY + 1, 9, 7, '#dc2626');
      px(ctx, cx - 3, headY + 4, 7, 2, '#1a0a0a');
      px(ctx, cx - 2, headY - 3, 4, 3, '#fbbf24');
    } else if (cfg.helmType === 'elf_hair') {
      px(ctx, cx - 5, headY, 11, 4, '#eab308'); // 금발
      px(ctx, cx - 5, headY + 2, 2, 6, '#ca8a04');
      px(ctx, cx - 4, headY + 2, 9, 2, '#15803d'); // 숲의 서클릿
      px(ctx, cx + 1, headY + 4, 2, 2, '#1e293b'); // 눈
    } else if (cfg.helmType === 'wizard_hood') {
      px(ctx, cx - 5, headY, 11, 9, '#2e1065');
      px(ctx, cx - 3, headY - 3, 6, 3, '#3b0764');
      px(ctx, cx - 1, headY - 5, 3, 2, '#4c1d95'); // 뾰족 모자 끝
      px(ctx, cx - 3, headY + 3, 7, 5, '#09070d'); // 어두운 얼굴 그림자
      px(ctx, cx + 1, headY + 4, 2, 2, '#38bdf8'); // 빛나는 마법사 안광
    } else if (cfg.helmType === 'assassin_mask') {
      px(ctx, cx - 5, headY, 11, 5, '#18181b');
      px(ctx, cx - 4, headY + 5, 9, 4, '#991b1b'); // 붉은 복면
      px(ctx, cx + 1, headY + 3, 2, 2, '#fef08a'); // 날카로운 안광
    } else if (cfg.helmType === 'oblivion_crown') {
      px(ctx, cx - 4, headY + 1, 9, 8, '#e7e2d8'); // 고대 두개골
      px(ctx, cx - 2, headY + 4, 2, 2, '#ef4444'); // 붉은 안광
      px(ctx, cx + 2, headY + 4, 2, 2, '#ef4444');
      px(ctx, cx - 5, headY - 2, 11, 3, '#ca8a04'); // 황금 왕관
      px(ctx, cx - 5, headY - 4, 2, 2, '#fde047');
      px(ctx, cx - 1, headY - 5, 3, 3, '#fde047');
      px(ctx, cx + 4, headY - 4, 2, 2, '#fde047');
    } else if (cfg.helmType === 'skull_hood') {
      px(ctx, cx - 5, headY, 11, 9, '#27272a');
      px(ctx, cx - 3, headY + 2, 7, 7, '#e5e0d5');
      px(ctx, cx + 1, headY + 4, 2, 2, '#dc2626');
    } else if (cfg.helmType === 'orc_helm') {
      px(ctx, cx - 5, headY, 11, 4, '#3f3f46');
      px(ctx, cx - 4, headY + 4, 9, 5, '#4d7c0f');
      px(ctx, cx + 2, headY + 5, 2, 1, '#dc2626');
      px(ctx, cx + 2, headY + 7, 2, 2, '#fef9c3'); // 오크 송곳니
    } else if (cfg.helmType === 'npc_cap') {
      px(ctx, cx - 5, headY, 11, 4, cfg.hatColor || '#7c2d12');
      px(ctx, cx + 1, headY + 4, 2, 2, '#1c1917');
    }

    // 5) 보조손 장비 (방패 / 쌍수 왼손검)
    if (cfg.hasShield) {
      const shX = pose === 'attack' && stepIdx === 1 ? cx - 9 : cx - 8;
      px(ctx, shX, torsoY + 1, 6, 10, '#475569');
      px(ctx, shX + 1, torsoY + 2, 4, 8, cfg.shieldColor || '#94a3b8');
      px(ctx, shX + 2, torsoY + 4, 2, 4, '#cfa863');
    }

    // 6) 주무기 & 공격 모션 (검 / 활 / 지팡이 / 쌍수 / 도끼 / 망치)
    const wp = cfg.weaponType;
    const bladeCol = cfg.bladeColor || '#e2e8f0';
    const hiltCol = '#cfa863';

    if (wp === 'greatsword' || wp === 'flamesword') {
      if (pose !== 'attack') {
        // 대기/이동 시 우측 대각선 위로 치켜든 대검
        px(ctx, cx + 5, torsoY + 5, 4, 2, hiltCol);
        for (let i = 0; i < 12; i++) {
          px(ctx, cx + 7 + Math.floor(i * 0.45), torsoY + 4 - i, 3, 2, bladeCol);
          if (wp === 'flamesword' && i % 2 === 0) {
            px(ctx, cx + 6 + Math.floor(i * 0.45), torsoY + 3 - i, 2, 2, '#f97316');
          }
        }
      } else if (stepIdx === 0) {
        // 공격 1단계: 머리 위로 크게 치켜듦
        px(ctx, cx + 2, headY - 2, 3, 3, hiltCol);
        px(ctx, cx + 1, headY - 12, 3, 10, bladeCol);
      } else if (stepIdx === 1) {
        // 공격 2단계: 전방 강타 + 궤적 아크!
        px(ctx, cx + 6, torsoY + 5, 14, 3, bladeCol);
        px(ctx, cx + 5, torsoY + 4, 3, 5, hiltCol);
        // 초승달 검기 도트 이펙트
        px(ctx, cx + 13, torsoY - 5, 4, 3, 'rgba(255,255,255,0.85)');
        px(ctx, cx + 16, torsoY - 2, 4, 9, wp === 'flamesword' ? '#fb923c' : 'rgba(226,232,240,0.9)');
        px(ctx, cx + 13, torsoY + 7, 4, 3, 'rgba(255,255,255,0.75)');
      } else {
        // 공격 3단계: 베고 난 하단 마무리
        px(ctx, cx + 6, torsoY + 8, 11, 3, bladeCol);
      }
    } else if (wp === 'bow') {
      // 활 몸체 곡선
      const pull = pose === 'attack' && stepIdx === 0 ? 3 : 0;
      px(ctx, cx + 7, torsoY - 2, 2, 13, cfg.bowColor || '#a16207');
      px(ctx, cx + 5, torsoY - 4, 2, 3, cfg.bowColor || '#a16207');
      px(ctx, cx + 5, torsoY + 10, 2, 3, cfg.bowColor || '#a16207');
      // 활시위
      px(ctx, cx + 5 - pull, torsoY - 2, 1, 13, '#e5e7eb');
      // 시위에 걸린 화살
      if (pose !== 'attack' || stepIdx <= 1) {
        px(ctx, cx + 4 - pull, torsoY + 4, 9 + pull, 1, '#fde047');
        px(ctx, cx + 12, torsoY + 3, 2, 3, '#e2e8f0');
      }
    } else if (wp === 'staff') {
      const lift = pose === 'attack' && stepIdx === 1 ? -4 : 0;
      px(ctx, cx + 7, torsoY - 5 + lift, 2, 22, '#78350f');
      // 지팡이 상단 수정구
      px(ctx, cx + 6, torsoY - 9 + lift, 4, 4, cfg.orbColor || '#38bdf8');
      if (pose === 'attack' && stepIdx === 1) {
        px(ctx, cx + 4, torsoY - 11 + lift, 8, 8, 'rgba(192, 132, 252, 0.55)');
        px(ctx, cx + 6, torsoY - 9 + lift, 4, 4, '#ffffff');
      }
    } else if (wp === 'dual') {
      if (pose !== 'attack') {
        px(ctx, cx - 9, torsoY + 4, 6, 2, bladeCol);
        px(ctx, cx + 6, torsoY + 2, 8, 2, bladeCol);
      } else if (stepIdx === 1) {
        // X자 쌍수 크로스 참격 도트!
        for (let i = 0; i < 10; i++) {
          px(ctx, cx + 7 + i, torsoY - 2 + i, 2, 2, '#f87171');
          px(ctx, cx + 7 + i, torsoY + 8 - i, 2, 2, '#fef08a');
        }
      } else {
        px(ctx, cx + 6, torsoY + 5, 10, 2, bladeCol);
      }
    } else if (wp === 'axe') {
      const offY = pose === 'attack' && stepIdx === 1 ? 4 : 0;
      px(ctx, cx + 6, torsoY - 2 + offY, 2, 12, '#713f12');
      px(ctx, cx + 7, torsoY - 3 + offY, 6, 6, '#9ca3af');
      if (pose === 'attack' && stepIdx === 1) {
        px(ctx, cx + 13, torsoY - 1, 3, 9, 'rgba(255,255,255,0.75)');
      }
    } else if (wp === 'hammer') {
      px(ctx, cx + 6, torsoY, 2, 10, '#78350f');
      px(ctx, cx + 4, torsoY - 3, 6, 4, '#94a3b8');
    }
  }

  // 대형 몬스터: 곰수인 & 돌 골렘 (46 x 50 도트)
  function bakeBruteActor(id, kind) {
    const W = 46;
    const H = 50;
    const sets = { idle: [], walk: [], attack: [] };
    const white = { idle: [], walk: [], attack: [] };

    function renderPose(pose, count) {
      for (let s = 0; s < count; s++) {
        const { c, ctx } = makeCanvas(W, H);
        const cx = 22;
        const baseY = 44;
        const bob = pose === 'walk' && s % 2 === 0 ? -2 : 0;
        const legL = pose === 'walk' ? (s === 0 ? -2 : s === 2 ? 2 : 0) : 0;
        const legR = -legL;

        if (kind === 'bear_kin') {
          // 곰수인: 거대한 갈색 털 근육질 야수 몸체
          px(ctx, cx - 6 + legL, baseY - 10, 5, 10, '#451a03');
          px(ctx, cx + 2 + legR, baseY - 10, 5, 10, '#451a03');
          px(ctx, cx - 9, baseY - 27 + bob, 19, 18, '#5c2b0e');
          px(ctx, cx - 7, baseY - 25 + bob, 15, 14, '#78350f');
          // 철제 어깨 갑옷 & 가죽 띠
          px(ctx, cx - 10, baseY - 27 + bob, 6, 6, '#52525b');
          px(ctx, cx - 8, baseY - 14 + bob, 17, 3, '#27272a');
          // 곰수인 머리 & 송곳니
          px(ctx, cx - 5, baseY - 35 + bob, 11, 9, '#713f12');
          px(ctx, cx + 2, baseY - 32 + bob, 2, 2, '#ef4444');
          px(ctx, cx + 3, baseY - 28 + bob, 2, 2, '#fef3c7');
          // 철침 박힌 거대 몽둥이
          const swingY = pose === 'attack' && s === 1 ? 8 : 0;
          px(ctx, cx + 9, baseY - 32 + swingY, 4, 20, '#451a03');
          px(ctx, cx + 8, baseY - 36 + swingY, 7, 10, '#52525b');
          px(ctx, cx + 15, baseY - 34 + swingY, 2, 2, '#e4e4e7');
          px(ctx, cx + 15, baseY - 29 + swingY, 2, 2, '#e4e4e7');
        } else {
          // 돌 골렘 (거대한 암석 거인 + 빛나는 룬 균열)
          px(ctx, cx - 7 + legL, baseY - 11, 6, 11, '#3f3f46');
          px(ctx, cx + 2 + legR, baseY - 11, 6, 11, '#3f3f46');
          px(ctx, cx - 11, baseY - 29 + bob, 23, 19, '#52525b');
          px(ctx, cx - 9, baseY - 27 + bob, 19, 15, '#71717a');
          // 가슴 황금/주황 마력 균열
          px(ctx, cx - 3, baseY - 23 + bob, 7, 2, '#f59e0b');
          px(ctx, cx - 1, baseY - 25 + bob, 3, 7, '#fbbf24');
          // 바위 머리
          px(ctx, cx - 6, baseY - 36 + bob, 13, 8, '#52525b');
          px(ctx, cx - 3, baseY - 33 + bob, 2, 2, '#fbbf24');
          px(ctx, cx + 2, baseY - 33 + bob, 2, 2, '#fbbf24');
          // 거대 바위 주먹 강타
          const punchX = pose === 'attack' && s === 1 ? 6 : 0;
          const punchY = pose === 'attack' && s === 1 ? 4 : 0;
          px(ctx, cx + 9 + punchX, baseY - 24 + punchY, 7, 13, '#3f3f46');
          px(ctx, cx + 10 + punchX, baseY - 23 + punchY, 5, 10, '#71717a');
        }

        sets[pose].push(c);
        white[pose].push(makeWhiteSilhouette(c));
      }
    }

    renderPose('idle', 2);
    renderPose('walk', 4);
    renderPose('attack', 3);

    actorFrames[id] = { frames: sets, white, w: W, h: H, scale: 2.1 };
  }

  // 필드 보스: '잿불왕 무덤군주' (58 x 64 대형 위압감 도트 스프라이트)
  function bakeEmberTombLord() {
    const W = 58;
    const H = 64;
    const sets = { idle: [], walk: [], attack: [] };
    const white = { idle: [], walk: [], attack: [] };

    function renderPose(pose, count) {
      for (let s = 0; s < count; s++) {
        const { c, ctx } = makeCanvas(W, H);
        const cx = 25;
        const baseY = 56;
        const bob = pose === 'walk' && s % 2 === 0 ? -2 : (pose === 'idle' && s === 1 ? -1 : 0);
        const legL = pose === 'walk' ? (s === 0 ? -3 : s === 2 ? 3 : 0) : 0;
        const legR = -legL;

        // 찢어진 심연의 핏빛 망토
        px(ctx, cx - 13, baseY - 36 + bob, 18, 28, '#450a0a');
        px(ctx, cx - 11, baseY - 34 + bob, 15, 24, '#7f1d1d');
        px(ctx, cx - 13, baseY - 10 + bob, 4, 4, '#450a0a');
        px(ctx, cx - 6, baseY - 9 + bob, 5, 5, '#7f1d1d');

        // 중장갑 그리브 다리
        px(ctx, cx - 6 + legL, baseY - 13, 5, 13, '#18181b');
        px(ctx, cx + 2 + legR, baseY - 13, 5, 13, '#18181b');
        px(ctx, cx - 6 + legL, baseY - 8, 5, 3, '#cfa863');
        px(ctx, cx + 2 + legR, baseY - 8, 5, 3, '#cfa863');

        // 흑금 흉갑 & 가시 견갑
        px(ctx, cx - 9, baseY - 35 + bob, 19, 22, '#18181b');
        px(ctx, cx - 7, baseY - 33 + bob, 15, 18, '#27272a');
        // 고대 흉골 금장 문양
        px(ctx, cx - 5, baseY - 30 + bob, 11, 2, '#d4d4d8');
        px(ctx, cx - 5, baseY - 26 + bob, 11, 2, '#d4d4d8');
        px(ctx, cx - 4, baseY - 22 + bob, 9, 2, '#a1a1aa');
        px(ctx, cx - 1, baseY - 31 + bob, 3, 12, '#eab308');

        // 거대 가시 어깨 견갑
        px(ctx, cx - 13, baseY - 36 + bob, 6, 7, '#27272a');
        px(ctx, cx + 8, baseY - 36 + bob, 6, 7, '#27272a');
        px(ctx, cx - 14, baseY - 39 + bob, 2, 3, '#eab308');
        px(ctx, cx + 13, baseY - 39 + bob, 2, 3, '#eab308');

        // 무덤군주 두개골 + 타오르는 안광 + 황금 뿔 왕관
        const headY = baseY - 47 + bob;
        px(ctx, cx - 5, headY + 2, 11, 10, '#e4e4e7');
        px(ctx, cx - 3, headY + 5, 3, 3, '#ef4444');
        px(ctx, cx + 2, headY + 5, 3, 3, '#ef4444');
        px(ctx, cx - 2, headY + 6, 1, 1, '#fef08a');
        px(ctx, cx + 3, headY + 6, 1, 1, '#fef08a');
        // 황금 왕관
        px(ctx, cx - 6, headY - 1, 13, 4, '#ca8a04');
        px(ctx, cx - 6, headY - 5, 2, 4, '#fde047');
        px(ctx, cx - 1, headY - 6, 3, 5, '#fde047');
        px(ctx, cx + 5, headY - 5, 2, 4, '#fde047');

        // 타오르는 대검 (업화의 대검)
        if (pose === 'attack' && s === 1) {
          // 전방 업화 참격!
          px(ctx, cx + 8, baseY - 26, 22, 4, '#fef08a');
          px(ctx, cx + 9, baseY - 28, 20, 2, '#f97316');
          px(ctx, cx + 9, baseY - 22, 20, 2, '#dc2626');
          px(ctx, cx + 22, baseY - 38, 7, 24, 'rgba(249, 115, 22, 0.88)');
          px(ctx, cx + 25, baseY - 34, 4, 16, '#fef08a');
        } else {
          const lift = pose === 'attack' && s === 0 ? -8 : 0;
          px(ctx, cx + 9, baseY - 24 + lift, 5, 3, '#eab308');
          for (let i = 0; i < 18; i++) {
            const bx = cx + 11 + Math.floor(i * 0.45);
            const by = baseY - 26 - i + lift;
            px(ctx, bx, by, 4, 2, '#fde047');
            px(ctx, bx - 1, by - 1, 2, 2, i % 2 === 0 ? '#ef4444' : '#f97316');
          }
        }

        sets[pose].push(c);
        white[pose].push(makeWhiteSilhouette(c));
      }
    }

    renderPose('idle', 2);
    renderPose('walk', 4);
    renderPose('attack', 3);

    actorFrames.ember_tomb_lord = { frames: sets, white, w: W, h: H, scale: 2.35 };
  }

  // 신규 2단계 몬스터 4종 전용 도트 베이킹 (이리수인 / 반마족 궁수 / 불꽃 임프 / 잿빛 강령술사)
  function bakeStage2Monsters() {
    const counts = { idle: 2, walk: 4, attack: 3 };

    // 1) wolf_kin (이리수인: 잿빛·은회색 털, 붉은 안광, 전경 자세 + 발톱 참격)
    {
      const W = 42;
      const H = 44;
      const sets = { idle: [], walk: [], attack: [] };
      const white = { idle: [], walk: [], attack: [] };
      Object.keys(counts).forEach((pose) => {
        for (let s = 0; s < counts[pose]; s++) {
          const { c, ctx } = makeCanvas(W, H);
          const cx = 20;
          const baseY = 39;
          const bob = pose === 'walk' && s % 2 === 0 ? -2 : 0;
          const stride = pose === 'walk' ? (s === 0 ? -3 : s === 2 ? 3 : 0) : 0;
          const lunge = pose === 'attack' && s === 1 ? 3 : 0;

          // 꼬리 & 뒷다리
          px(ctx, cx - 12, baseY - 16 + bob, 6, 4, '#52525b');
          px(ctx, cx - 14, baseY - 18 + bob, 4, 3, '#94a3b8');
          px(ctx, cx - 5 + stride, baseY - 10, 4, 10, '#3f3f46');
          px(ctx, cx + 2 - stride, baseY - 10, 4, 10, '#52525b');

          // 전경 야수 상체 (잿빛·은회색 털)
          px(ctx, cx - 6 + lunge, baseY - 24 + bob, 14, 14, '#52525b');
          px(ctx, cx - 4 + lunge, baseY - 22 + bob, 10, 10, '#94a3b8');
          px(ctx, cx - 2 + lunge, baseY - 20 + bob, 6, 6, '#cbd5e1');

          // 뾰족한 귀 & 늑대 주둥이 + 붉은 안광
          px(ctx, cx - 2 + lunge, baseY - 32 + bob, 9, 8, '#52525b');
          px(ctx, cx - 1 + lunge, baseY - 36 + bob, 3, 4, '#71717a');
          px(ctx, cx + 3 + lunge, baseY - 36 + bob, 3, 4, '#71717a');
          px(ctx, cx + 6 + lunge, baseY - 29 + bob, 5, 4, '#71717a');
          px(ctx, cx + 4 + lunge, baseY - 30 + bob, 2, 2, '#ef4444');
          px(ctx, cx + 7 + lunge, baseY - 26 + bob, 3, 1, '#f8fafc');

          // 날카로운 은빛 발톱 & 할퀴기 궤적
          if (pose === 'attack' && s === 1) {
            for (let k = 0; k < 9; k++) {
              px(ctx, cx + 9 + k, baseY - 27 + k, 2, 2, '#f87171');
              px(ctx, cx + 11 + k, baseY - 29 + k, 2, 2, '#fef08a');
            }
          } else {
            px(ctx, cx + 7 + lunge, baseY - 19 + bob, 5, 3, '#cbd5e1');
          }

          sets[pose].push(c);
          white[pose].push(makeWhiteSilhouette(c));
        }
      });
      actorFrames.wolf_kin = { frames: sets, white, w: W, h: H, scale: 2.02 };
    }

    // 2) hoof_archer (반마족 궁수: 적갈색 반마 하체·청동 갑주·대형 장궁 사격)
    {
      const W = 48;
      const H = 50;
      const sets = { idle: [], walk: [], attack: [] };
      const white = { idle: [], walk: [], attack: [] };
      Object.keys(counts).forEach((pose) => {
        for (let s = 0; s < counts[pose]; s++) {
          const { c, ctx } = makeCanvas(W, H);
          const cx = 22;
          const baseY = 44;
          const bob = pose === 'walk' && s % 2 === 0 ? -2 : 0;
          const step = pose === 'walk' ? (s === 0 ? -2 : s === 2 ? 2 : 0) : 0;

          // 4족 적갈색 반마 하체 & 발굽
          px(ctx, cx - 11 + step, baseY - 11, 4, 11, '#7c2d12');
          px(ctx, cx - 5 - step, baseY - 11, 4, 11, '#431407');
          px(ctx, cx + 2 + step, baseY - 11, 4, 11, '#7c2d12');
          px(ctx, cx + 7 - step, baseY - 11, 4, 11, '#431407');
          px(ctx, cx - 13, baseY - 20 + bob, 24, 10, '#9a3412');
          px(ctx, cx - 11, baseY - 18 + bob, 20, 7, '#b45309');
          px(ctx, cx - 16, baseY - 21 + bob, 4, 7, '#431407');

          // 상체 청동 흉갑 & 투구
          px(ctx, cx - 3, baseY - 32 + bob, 11, 13, '#44403c');
          px(ctx, cx - 1, baseY - 30 + bob, 7, 9, '#cfa863');
          px(ctx, cx - 2, baseY - 40 + bob, 9, 8, '#57534e');
          px(ctx, cx - 1, baseY - 43 + bob, 7, 3, '#f59e0b');
          px(ctx, cx + 4, baseY - 37 + bob, 2, 2, '#fef08a');

          // 대형 장궁 & 당겨진 시위
          const pull = pose === 'attack' && s === 0 ? 3 : 0;
          px(ctx, cx + 10, baseY - 36 + bob, 2, 17, '#d97706');
          px(ctx, cx + 8, baseY - 38 + bob, 2, 3, '#d97706');
          px(ctx, cx + 8, baseY - 20 + bob, 2, 3, '#d97706');
          px(ctx, cx + 8 - pull, baseY - 35 + bob, 1, 15, '#e5e7eb');
          if (pose !== 'attack' || s <= 1) {
            px(ctx, cx + 6 - pull, baseY - 28 + bob, 10 + pull, 2, '#fde047');
            px(ctx, cx + 15, baseY - 29 + bob, 3, 4, '#f8fafc');
          }

          sets[pose].push(c);
          white[pose].push(makeWhiteSilhouette(c));
        }
      });
      actorFrames.hoof_archer = { frames: sets, white, w: W, h: H, scale: 2.08 };
    }

    // 3) flame_imp (불꽃 임프: 소형 주홍·황금 화염 악마, 뿔·날개 + 화염구 투척)
    {
      const W = 36;
      const H = 40;
      const sets = { idle: [], walk: [], attack: [] };
      const white = { idle: [], walk: [], attack: [] };
      Object.keys(counts).forEach((pose) => {
        for (let s = 0; s < counts[pose]; s++) {
          const { c, ctx } = makeCanvas(W, H);
          const cx = 18;
          const baseY = 34;
          const hover = (pose === 'walk' || pose === 'idle') && s % 2 === 1 ? -2 : 0;
          const wingY = s % 2 === 0 ? -3 : 1;

          // 박쥐형 화염 날개
          px(ctx, cx - 12, baseY - 22 + hover + wingY, 8, 9, '#7f1d1d');
          px(ctx, cx - 10, baseY - 20 + hover + wingY, 5, 6, '#ea580c');

          // 다리 & 주홍 몸체
          px(ctx, cx - 4, baseY - 8 + hover, 3, 8, '#991b1b');
          px(ctx, cx + 2, baseY - 8 + hover, 3, 8, '#991b1b');
          px(ctx, cx - 5, baseY - 20 + hover, 11, 12, '#dc2626');
          px(ctx, cx - 3, baseY - 18 + hover, 7, 8, '#f97316');

          // 악마 뿔 머리 & 황금 눈
          px(ctx, cx - 4, baseY - 28 + hover, 9, 8, '#dc2626');
          px(ctx, cx - 5, baseY - 32 + hover, 2, 4, '#27272a');
          px(ctx, cx + 4, baseY - 32 + hover, 2, 4, '#27272a');
          px(ctx, cx + 1, baseY - 25 + hover, 3, 2, '#fef08a');

          // 손끝 화염구 투척 모션
          if (pose === 'attack' && s >= 1) {
            px(ctx, cx + 7, baseY - 23 + hover, 7, 7, '#f97316');
            px(ctx, cx + 9, baseY - 21 + hover, 4, 4, '#fef08a');
          } else {
            px(ctx, cx + 6, baseY - 19 + hover, 4, 4, '#fb923c');
          }

          sets[pose].push(c);
          white[pose].push(makeWhiteSilhouette(c));
        }
      });
      actorFrames.flame_imp = { frames: sets, white, w: W, h: H, scale: 1.92 };
    }

    // 4) ash_necromancer (잿빛 강령술사: 자색·잿빛 후드 로브, 해골 지팡이, 보랏빛 영혼 구슬)
    {
      const W = 42;
      const H = 46;
      const sets = { idle: [], walk: [], attack: [] };
      const white = { idle: [], walk: [], attack: [] };
      Object.keys(counts).forEach((pose) => {
        for (let s = 0; s < counts[pose]; s++) {
          const { c, ctx } = makeCanvas(W, H);
          const cx = 19;
          const baseY = 41;
          const bob = pose === 'walk' && s % 2 === 0 ? -1 : 0;

          // 잿빛·자색 로브 자락
          px(ctx, cx - 8, baseY - 24 + bob, 16, 23, '#27272a');
          px(ctx, cx - 6, baseY - 23 + bob, 12, 21, '#3b0764');
          px(ctx, cx - 2, baseY - 22 + bob, 4, 19, '#6b21a8');
          px(ctx, cx - 9, baseY - 25 + bob, 5, 6, '#52525b');
          px(ctx, cx + 4, baseY - 25 + bob, 5, 6, '#52525b');

          // 깊은 후드와 보랏빛 안광
          px(ctx, cx - 5, baseY - 35 + bob, 11, 11, '#3f3f46');
          px(ctx, cx - 3, baseY - 32 + bob, 8, 7, '#09090b');
          px(ctx, cx + 1, baseY - 30 + bob, 3, 2, '#e879f9');

          // 해골 마도 지팡이 & 영혼 구슬 시전
          const lift = pose === 'attack' && s === 1 ? -4 : 0;
          px(ctx, cx + 9, baseY - 30 + lift, 2, 27, '#57534e');
          px(ctx, cx + 7, baseY - 35 + lift, 6, 5, '#e4e4e7');
          px(ctx, cx + 9, baseY - 33 + lift, 2, 2, '#a855f7');
          if (pose === 'attack' && s >= 1) {
            px(ctx, cx + 5, baseY - 39 + lift, 10, 10, 'rgba(192, 132, 252, 0.55)');
            px(ctx, cx + 8, baseY - 37 + lift, 4, 4, '#f0abfc');
          }

          sets[pose].push(c);
          white[pose].push(makeWhiteSilhouette(c));
        }
      });
      actorFrames.ash_necromancer = { frames: sets, white, w: W, h: H, scale: 2.05 };
    }
  }

  function bakeHumanoidActor(id, cfg) {
    const W = 40;
    const H = 44;
    const sets = { idle: [], walk: [], attack: [] };
    const white = { idle: [], walk: [], attack: [] };
    const crimson = { idle: [], walk: [], attack: [] };

    const counts = { idle: 2, walk: 4, attack: 3 };
    Object.keys(counts).forEach((pose) => {
      for (let i = 0; i < counts[pose]; i++) {
        const { c, ctx } = makeCanvas(W, H);
        drawHumanoidPixelFrame(ctx, cfg, pose, i);
        sets[pose].push(c);
        white[pose].push(makeWhiteSilhouette(c));
        crimson[pose].push(makeTintedSilhouette(c, '#c9302c'));
      }
    });

    actorFrames[id] = { frames: sets, white, crimson, w: W, h: H, scale: cfg.scale || 2.05 };
  }

  function bakeAllActors() {
    // --- 플레이어 4대 직업 ---
    bakeHumanoidActor('knight', {
      helmType: 'knight_helm',
      armorMain: '#94a3b8',
      armorDark: '#475569',
      pauldronColor: '#cbd5e1',
      trimColor: '#cfa863',
      capeColor: '#991b1b',
      capeDark: '#450a0a',
      legColor: '#475569',
      bootColor: '#1e293b',
      hasShield: true,
      shieldColor: '#cbd5e1',
      weaponType: 'greatsword',
      bladeColor: '#f1f5f9'
    });

    bakeHumanoidActor('elf', {
      helmType: 'elf_hair',
      skinColor: '#f3d2b3',
      armorMain: '#166534',
      armorDark: '#14532d',
      trimColor: '#ca8a04',
      capeColor: '#14532d',
      capeDark: '#052e16',
      legColor: '#3f2e1e',
      bootColor: '#451a03',
      weaponType: 'bow',
      bowColor: '#b45309'
    });

    bakeHumanoidActor('wizard', {
      helmType: 'wizard_hood',
      armorMain: '#3b0764',
      armorDark: '#1e1b4b',
      isRobe: true,
      pauldronColor: '#581c87',
      trimColor: '#eab308',
      capeColor: '#4c1d95',
      capeDark: '#1e1b4b',
      weaponType: 'staff',
      orbColor: '#38bdf8'
    });

    bakeHumanoidActor('dark', {
      helmType: 'assassin_mask',
      armorMain: '#27272a',
      armorDark: '#09090b',
      pauldronColor: '#3f3f46',
      trimColor: '#991b1b',
      capeColor: '#18181b',
      capeDark: '#09090b',
      legColor: '#18181b',
      bootColor: '#09090b',
      weaponType: 'dual',
      bladeColor: '#cbd5e1'
    });

    // --- 변신 3종 (오크 전사 / 붉은 기사 / 망각의 기사) ---
    bakeHumanoidActor('poly_orc', {
      helmType: 'orc_helm',
      skinColor: '#4d7c0f',
      armorMain: '#713f12',
      armorDark: '#451a03',
      pauldronColor: '#52525b',
      trimColor: '#a16207',
      legColor: '#365314',
      bootColor: '#292524',
      weaponType: 'axe',
      scale: 2.1
    });

    bakeHumanoidActor('poly_red_knight', {
      helmType: 'red_helm',
      armorMain: '#b91c1c',
      armorDark: '#7f1d1d',
      pauldronColor: '#ef4444',
      trimColor: '#fbbf24',
      capeColor: '#18181b',
      capeDark: '#09090b',
      legColor: '#7f1d1d',
      bootColor: '#450a0a',
      hasShield: true,
      shieldColor: '#991b1b',
      weaponType: 'flamesword',
      bladeColor: '#fef08a',
      scale: 2.12
    });

    bakeHumanoidActor('poly_oblivion_knight', {
      helmType: 'oblivion_crown',
      isSkeleton: true,
      armorOverlay: '#27272a',
      pauldronColor: '#3f3f46',
      trimColor: '#eab308',
      capeColor: '#7f1d1d',
      capeDark: '#3b0712',
      legColor: '#27272a',
      bootColor: '#18181b',
      weaponType: 'flamesword',
      bladeColor: '#fde047',
      scale: 2.18
    });

    // --- 일반 몬스터 4종 + 필드 보스 ---
    bakeHumanoidActor('orc_warrior', {
      helmType: 'orc_helm',
      skinColor: '#4d7c0f',
      armorMain: '#5c3a21',
      armorDark: '#3b2313',
      legColor: '#3f6212',
      bootColor: '#27272a',
      weaponType: 'axe',
      scale: 2.0
    });

    bakeHumanoidActor('skeleton_archer', {
      helmType: 'skull_hood',
      isSkeleton: true,
      legColor: '#d6d3d1',
      bootColor: '#44403c',
      weaponType: 'bow',
      bowColor: '#d6d3d1',
      scale: 2.0
    });

    bakeBruteActor('bear_kin', 'bear_kin');
    bakeBruteActor('stone_golem', 'stone_golem');
    bakeEmberTombLord();
    bakeStage2Monsters();

    // --- 거점 NPC 3종 ---
    bakeHumanoidActor('npc_dora', {
      helmType: 'npc_cap',
      hatColor: '#991b1b',
      skinColor: '#f3d2b3',
      armorMain: '#7c2d12',
      armorDark: '#431407',
      isRobe: true,
      trimColor: '#fbbf24'
    });

    bakeHumanoidActor('npc_blacksmith', {
      helmType: 'npc_cap',
      hatColor: '#3f3f46',
      skinColor: '#d6a27a',
      armorMain: '#44403c',
      armorDark: '#1c1917',
      pauldronColor: '#78716c',
      trimColor: '#f97316',
      weaponType: 'hammer'
    });

    bakeHumanoidActor('npc_warehouse', {
      helmType: 'npc_cap',
      hatColor: '#1e3a8a',
      skinColor: '#e7c3a1',
      armorMain: '#1e3a8a',
      armorDark: '#172554',
      isRobe: true,
      trimColor: '#fde047'
    });

    bakeCanyonAndArchwyrmMonsters();
  }

  // [Phase C12] 검은 비늘 협곡 몬스터 4종 + 야외 보스 카르곤 + 잿빛 고룡 벨코르 대형 실루엣 베이킹
  const CUSTOM_C12_ACTOR_KEYS = new Set([
    'canyon_ossified_lancer',
    'crag_horn_crusher',
    'canyon_storm_sorcerer',
    'canyon_ember_wing',
    'black_scale_overlord',
    'ashen_archwyrm_velkor'
  ]);

  function bakeCanyonAndArchwyrmMonsters() {
    const counts = { idle: 2, walk: 4, attack: 3 };
    const outline = '#090b08';

    // 1) canyon_ossified_lancer (협곡 골각 창기병: 44x48, 백골 투구 + 장창 + 암흑 망토)
    {
      const W = 44;
      const H = 48;
      const sets = { idle: [], walk: [], attack: [] };
      const white = { idle: [], walk: [], attack: [] };
      Object.keys(counts).forEach((pose) => {
        for (let s = 0; s < counts[pose]; s += 1) {
          const { c, ctx } = makeCanvas(W, H);
          const cx = 19;
          const baseY = 43;
          const bob = pose === 'walk' && s % 2 === 0 ? -1 : pose === 'idle' && s === 1 ? -1 : 0;
          const stride = pose === 'walk' ? (s === 0 ? -2 : s === 2 ? 2 : 0) : 0;
          // 어두운 너덜 망토
          px(ctx, cx - 9, baseY - 26 + bob, 11, 20, '#1f2428');
          px(ctx, cx - 8, baseY - 24 + bob, 8, 16, '#2a1d24');
          // 뼈다리 + 흑철 정강이받이
          px(ctx, cx - 4 + stride, baseY - 11, 3, 11, '#353a3f');
          px(ctx, cx + 2 - stride, baseY - 11, 3, 11, '#353a3f');
          px(ctx, cx - 4 + stride, baseY - 5, 3, 3, '#e6dec8');
          px(ctx, cx + 2 - stride, baseY - 5, 3, 3, '#e6dec8');
          // 골각 흉갑
          px(ctx, cx - 6, baseY - 26 + bob, 13, 16, outline);
          px(ctx, cx - 5, baseY - 25 + bob, 11, 14, '#353a3f');
          px(ctx, cx - 4, baseY - 23 + bob, 9, 2, '#e6dec8');
          px(ctx, cx - 4, baseY - 19 + bob, 9, 2, '#e6dec8');
          px(ctx, cx - 3, baseY - 15 + bob, 7, 2, '#9aa6b5');
          // 해골 투구 + 붉은 안광
          px(ctx, cx - 5, baseY - 36 + bob, 11, 10, outline);
          px(ctx, cx - 4, baseY - 35 + bob, 9, 8, '#e6dec8');
          px(ctx, cx - 5, baseY - 36 + bob, 11, 3, '#535b63');
          px(ctx, cx - 2, baseY - 31 + bob, 2, 2, '#c9302c');
          px(ctx, cx + 2, baseY - 31 + bob, 2, 2, '#c9302c');
          // 협곡 장창 (공격 시 전방 찌르기)
          const thrust = pose === 'attack' && s === 1 ? 8 : pose === 'attack' && s === 0 ? -3 : 0;
          px(ctx, cx + 2 + thrust, baseY - 22 + bob, 18, 2, '#5c4632');
          px(ctx, cx + 19 + thrust, baseY - 24 + bob, 5, 6, '#9aa6b5');
          px(ctx, cx + 22 + thrust, baseY - 23 + bob, 3, 4, '#cfd8e3');
          sets[pose].push(c);
          white[pose].push(makeWhiteSilhouette(c));
        }
      });
      actorFrames.canyon_ossified_lancer = { frames: sets, white, w: W, h: H, scale: 2.05 };
    }

    // 2) crag_horn_crusher (암벽 거각 분쇄자: 50x52, 거대 현무암 뿔 괴수 + 분쇄 주먹)
    {
      const W = 50;
      const H = 52;
      const sets = { idle: [], walk: [], attack: [] };
      const white = { idle: [], walk: [], attack: [] };
      Object.keys(counts).forEach((pose) => {
        for (let s = 0; s < counts[pose]; s += 1) {
          const { c, ctx } = makeCanvas(W, H);
          const cx = 24;
          const baseY = 47;
          const bob = pose === 'walk' && s % 2 === 0 ? -2 : pose === 'idle' && s === 1 ? -1 : 0;
          const stride = pose === 'walk' ? (s === 0 ? -3 : s === 2 ? 3 : 0) : 0;
          // 굵은 암석 다리
          px(ctx, cx - 9 + stride, baseY - 12, 7, 12, outline);
          px(ctx, cx - 8 + stride, baseY - 11, 5, 10, '#353a3f');
          px(ctx, cx + 3 - stride, baseY - 12, 7, 12, outline);
          px(ctx, cx + 4 - stride, baseY - 11, 5, 10, '#353a3f');
          // 육중한 바위 몸통 + 용암 균열
          px(ctx, cx - 13, baseY - 33 + bob, 26, 23, outline);
          px(ctx, cx - 12, baseY - 32 + bob, 24, 21, '#2b3036');
          px(ctx, cx - 10, baseY - 30 + bob, 18, 9, '#535b63');
          px(ctx, cx - 4, baseY - 24 + bob, 8, 2, '#d95b16');
          px(ctx, cx - 2, baseY - 22 + bob, 4, 4, '#f2992e');
          // 쌍거각(거대 뿔) + 맹수 머리
          px(ctx, cx - 14, baseY - 43 + bob, 5, 9, '#e6dec8');
          px(ctx, cx + 9, baseY - 43 + bob, 5, 9, '#e6dec8');
          px(ctx, cx - 8, baseY - 39 + bob, 16, 10, outline);
          px(ctx, cx - 7, baseY - 38 + bob, 14, 8, '#3b2d20');
          px(ctx, cx - 4, baseY - 35 + bob, 3, 2, '#f2992e');
          px(ctx, cx + 2, baseY - 35 + bob, 3, 2, '#f2992e');
          // 거대 암벽 분쇄 주먹
          const slamY = pose === 'attack' && s === 1 ? 8 : pose === 'attack' && s === 0 ? -7 : 0;
          px(ctx, cx - 17, baseY - 25 + bob + slamY, 7, 13, '#353a3f');
          px(ctx, cx + 10, baseY - 25 + bob + slamY, 9, 14, '#535b63');
          if (pose === 'attack' && s === 1) {
            px(ctx, cx + 8, baseY - 9, 14, 4, '#f2992e');
          }
          sets[pose].push(c);
          white[pose].push(makeWhiteSilhouette(c));
        }
      });
      actorFrames.crag_horn_crusher = { frames: sets, white, w: W, h: H, scale: 2.15 };
    }

    // 3) canyon_storm_sorcerer (협곡 흑뢰 마도사: 42x48, 감청 흑뢰 로브 + 번개 지팡이)
    {
      const W = 42;
      const H = 48;
      const sets = { idle: [], walk: [], attack: [] };
      const white = { idle: [], walk: [], attack: [] };
      Object.keys(counts).forEach((pose) => {
        for (let s = 0; s < counts[pose]; s += 1) {
          const { c, ctx } = makeCanvas(W, H);
          const cx = 19;
          const baseY = 43;
          const floatY = Math.round(Math.sin((s + 0.5) * 1.6) * 1.5);
          // 흑뢰 로브
          px(ctx, cx - 8, baseY - 26 + floatY, 17, 24, outline);
          px(ctx, cx - 7, baseY - 25 + floatY, 15, 22, '#2a1d24');
          px(ctx, cx - 5, baseY - 24 + floatY, 11, 18, '#2d3554');
          px(ctx, cx - 1, baseY - 23 + floatY, 3, 18, '#7c3aed');
          // 뾰족 두건 + 안광
          px(ctx, cx - 6, baseY - 37 + floatY, 13, 12, outline);
          px(ctx, cx - 5, baseY - 36 + floatY, 11, 10, '#1f2428');
          px(ctx, cx - 3, baseY - 32 + floatY, 7, 6, '#090b08');
          px(ctx, cx - 2, baseY - 30 + floatY, 2, 2, '#3b82f6');
          px(ctx, cx + 2, baseY - 30 + floatY, 2, 2, '#3b82f6');
          // 흑뢰 지팡이 & 번개 구슬
          const lift = pose === 'attack' && s === 1 ? -5 : 0;
          px(ctx, cx + 9, baseY - 34 + floatY + lift, 2, 28, '#5c4632');
          px(ctx, cx + 7, baseY - 38 + floatY + lift, 6, 6, '#7c3aed');
          px(ctx, cx + 8, baseY - 37 + floatY + lift, 4, 4, '#3b82f6');
          px(ctx, cx + 9, baseY - 36 + floatY + lift, 2, 2, '#fff7d6');
          if (pose === 'attack' && s === 1) {
            px(ctx, cx + 14, baseY - 36 + floatY, 6, 2, '#3b82f6');
            px(ctx, cx + 16, baseY - 34 + floatY, 5, 2, '#fff7d6');
          }
          sets[pose].push(c);
          white[pose].push(makeWhiteSilhouette(c));
        }
      });
      actorFrames.canyon_storm_sorcerer = { frames: sets, white, w: W, h: H, scale: 2.05 };
    }

    // 4) canyon_ember_wing (협곡 화염 비수: 48x46, 비행 비늘 날개 + 화염 숨결)
    {
      const W = 48;
      const H = 46;
      const sets = { idle: [], walk: [], attack: [] };
      const white = { idle: [], walk: [], attack: [] };
      Object.keys(counts).forEach((pose) => {
        for (let s = 0; s < counts[pose]; s += 1) {
          const { c, ctx } = makeCanvas(W, H);
          const cx = 24;
          const baseY = 38;
          const flap = s % 2 === 0 ? -4 : 3;
          // 좌우 화염 비늘 날개
          px(ctx, cx - 21, baseY - 27 + flap, 15, 11, outline);
          px(ctx, cx - 20, baseY - 26 + flap, 13, 9, '#7a1c1c');
          px(ctx, cx - 18, baseY - 24 + flap, 9, 5, '#d95b16');
          px(ctx, cx + 6, baseY - 27 + flap, 15, 11, outline);
          px(ctx, cx + 7, baseY - 26 + flap, 13, 9, '#7a1c1c');
          px(ctx, cx + 9, baseY - 24 + flap, 9, 5, '#d95b16');
          // 비늘 몸통 & 꼬리
          px(ctx, cx - 7, baseY - 23, 14, 15, outline);
          px(ctx, cx - 6, baseY - 22, 12, 13, '#353a3f');
          px(ctx, cx - 3, baseY - 19, 6, 7, '#d95b16');
          px(ctx, cx - 2, baseY - 17, 4, 4, '#f2992e');
          px(ctx, cx - 12, baseY - 10, 7, 4, '#2b3036');
          // 뿔 달린 비수 머리
          px(ctx, cx - 4, baseY - 32, 11, 9, outline);
          px(ctx, cx - 3, baseY - 31, 9, 7, '#535b63');
          px(ctx, cx - 4, baseY - 35, 3, 4, '#e6dec8');
          px(ctx, cx + 2, baseY - 35, 3, 4, '#e6dec8');
          px(ctx, cx + 2, baseY - 29, 2, 2, '#f2c94c');
          if (pose === 'attack' && s === 1) {
            px(ctx, cx + 7, baseY - 29, 10, 5, '#d95b16');
            px(ctx, cx + 9, baseY - 28, 7, 3, '#f2c94c');
            px(ctx, cx + 11, baseY - 27, 4, 1, '#fff7d6');
          }
          sets[pose].push(c);
          white[pose].push(makeWhiteSilhouette(c));
        }
      });
      actorFrames.canyon_ember_wing = { frames: sets, white, w: W, h: H, scale: 2.05 };
    }

    // 5) black_scale_overlord (검은 비늘 패주 카르곤: 62x68 대형 야외 보스)
    {
      const W = 62;
      const H = 68;
      const sets = { idle: [], walk: [], attack: [] };
      const white = { idle: [], walk: [], attack: [] };
      Object.keys(counts).forEach((pose) => {
        for (let s = 0; s < counts[pose]; s += 1) {
          const { c, ctx } = makeCanvas(W, H);
          const cx = 27;
          const baseY = 60;
          const bob = pose === 'walk' && s % 2 === 0 ? -2 : pose === 'idle' && s === 1 ? -1 : 0;
          const legL = pose === 'walk' ? (s === 0 ? -3 : s === 2 ? 3 : 0) : 0;
          const legR = -legL;
          // 용비늘 망토
          px(ctx, cx - 15, baseY - 39 + bob, 20, 31, '#1f2428');
          px(ctx, cx - 13, baseY - 37 + bob, 16, 26, '#7a1c1c');
          // 흑비늘 다리
          px(ctx, cx - 7 + legL, baseY - 14, 6, 14, '#141816');
          px(ctx, cx + 2 + legR, baseY - 14, 6, 14, '#141816');
          px(ctx, cx - 7 + legL, baseY - 9, 6, 3, '#b8861b');
          px(ctx, cx + 2 + legR, baseY - 9, 6, 3, '#b8861b');
          // 검은 비늘 중장갑 흉갑 + 업화 코어
          px(ctx, cx - 11, baseY - 38 + bob, 23, 25, outline);
          px(ctx, cx - 10, baseY - 37 + bob, 21, 23, '#1f2428');
          px(ctx, cx - 8, baseY - 35 + bob, 17, 18, '#353a3f');
          px(ctx, cx - 4, baseY - 31 + bob, 9, 8, '#7a1c1c');
          px(ctx, cx - 3, baseY - 30 + bob, 7, 6, '#d95b16');
          px(ctx, cx - 1, baseY - 29 + bob, 3, 4, '#f2c94c');
          // 거대 비늘 견갑 + 황금 가시
          px(ctx, cx - 16, baseY - 40 + bob, 8, 9, '#2b3036');
          px(ctx, cx + 9, baseY - 40 + bob, 8, 9, '#2b3036');
          px(ctx, cx - 17, baseY - 44 + bob, 3, 5, '#f2c94c');
          px(ctx, cx + 15, baseY - 44 + bob, 3, 5, '#f2c94c');
          // 쌍뿔 흑비늘 투구 + 불타는 안광
          const headY = baseY - 51 + bob;
          px(ctx, cx - 7, headY, 15, 13, outline);
          px(ctx, cx - 6, headY + 1, 13, 11, '#2b3036');
          px(ctx, cx - 10, headY - 6, 4, 8, '#e6dec8');
          px(ctx, cx + 7, headY - 6, 4, 8, '#e6dec8');
          px(ctx, cx - 3, headY + 5, 3, 2, '#f2992e');
          px(ctx, cx + 2, headY + 5, 3, 2, '#f2992e');
          // 흑요석 업화 대검
          if (pose === 'attack' && s === 1) {
            px(ctx, cx + 10, baseY - 28, 23, 5, '#d95b16');
            px(ctx, cx + 12, baseY - 27, 20, 3, '#f2c94c');
            px(ctx, cx + 24, baseY - 40, 7, 26, 'rgba(217, 91, 22, 0.85)');
            px(ctx, cx + 26, baseY - 36, 4, 18, '#fff7d6');
          } else {
            const lift = pose === 'attack' && s === 0 ? -7 : 0;
            px(ctx, cx + 10, baseY - 26 + lift, 6, 3, '#b8861b');
            for (let i = 0; i < 19; i += 1) {
              const bx = cx + 12 + Math.floor(i * 0.45);
              const by = baseY - 28 - i + lift;
              px(ctx, bx, by, 4, 2, '#353a3f');
              px(ctx, bx + 1, by, 2, 2, i % 2 === 0 ? '#d95b16' : '#f2c94c');
            }
          }
          sets[pose].push(c);
          white[pose].push(makeWhiteSilhouette(c));
        }
      });
      actorFrames.black_scale_overlord = { frames: sets, white, w: W, h: H, scale: 2.35 };
    }

    // 6) ashen_archwyrm_velkor (잿빛 고룡 벨코르: 84x84 최상위 대형 고룡 실루엣 — 박쥐형 날개, 뿔 달린 고룡 두개골, 업화 흉부 코어)
    {
      const W = 84;
      const H = 84;
      const sets = { idle: [], walk: [], attack: [] };
      const white = { idle: [], walk: [], attack: [] };
      Object.keys(counts).forEach((pose) => {
        for (let s = 0; s < counts[pose]; s += 1) {
          const { c, ctx } = makeCanvas(W, H);
          const cx = 42;
          const baseY = 74;
          const bob = pose === 'walk' && s % 2 === 0 ? -2 : pose === 'idle' && s === 1 ? -2 : 0;
          const wingLift = pose === 'attack' && s === 1 ? -8 : s % 2 === 0 ? -3 : 3;

          // 1) 거대 펼쳐진 박쥐형 고룡 날개 (좌·우 대칭 뼈대 + 검붉은 비막)
          // 왼쪽 날개
          px(ctx, cx - 39, baseY - 62 + bob + wingLift, 30, 28, outline);
          px(ctx, cx - 37, baseY - 60 + bob + wingLift, 27, 24, '#2a1d24');
          px(ctx, cx - 35, baseY - 56 + bob + wingLift, 23, 17, '#7a1c1c');
          px(ctx, cx - 39, baseY - 62 + bob + wingLift, 29, 4, '#535b63'); // 상단 날개 뼈대
          px(ctx, cx - 34, baseY - 58 + bob + wingLift, 3, 21, '#353a3f');
          px(ctx, cx - 25, baseY - 58 + bob + wingLift, 3, 22, '#353a3f');
          px(ctx, cx - 17, baseY - 56 + bob + wingLift, 3, 20, '#353a3f');
          px(ctx, cx - 37, baseY - 40 + bob + wingLift, 6, 4, '#d95b16');

          // 오른쪽 날개
          px(ctx, cx + 9, baseY - 62 + bob + wingLift, 30, 28, outline);
          px(ctx, cx + 10, baseY - 60 + bob + wingLift, 27, 24, '#2a1d24');
          px(ctx, cx + 12, baseY - 56 + bob + wingLift, 23, 17, '#7a1c1c');
          px(ctx, cx + 10, baseY - 62 + bob + wingLift, 29, 4, '#535b63');
          px(ctx, cx + 31, baseY - 58 + bob + wingLift, 3, 21, '#353a3f');
          px(ctx, cx + 22, baseY - 58 + bob + wingLift, 3, 22, '#353a3f');
          px(ctx, cx + 14, baseY - 56 + bob + wingLift, 3, 20, '#353a3f');
          px(ctx, cx + 31, baseY - 40 + bob + wingLift, 6, 4, '#d95b16');

          // 2) 뒤틀린 가시 꼬리
          px(ctx, cx - 28, baseY - 12, 22, 7, outline);
          px(ctx, cx - 26, baseY - 11, 19, 5, '#353a3f');
          px(ctx, cx - 31, baseY - 15, 5, 5, '#e6dec8');
          px(ctx, cx - 21, baseY - 14, 3, 3, '#d95b16');

          // 3) 고룡 뒷다리·앞발톱
          px(ctx, cx - 14, baseY - 15, 9, 15, outline);
          px(ctx, cx - 13, baseY - 14, 7, 13, '#353a3f');
          px(ctx, cx + 5, baseY - 15, 9, 15, outline);
          px(ctx, cx + 6, baseY - 14, 7, 13, '#353a3f');
          px(ctx, cx - 15, baseY - 3, 4, 3, '#e6dec8');
          px(ctx, cx + 11, baseY - 3, 4, 3, '#e6dec8');

          // 4) 거대 잿빛 비늘 동체 + 붉게 타오르는 흉부 업화 코어
          px(ctx, cx - 15, baseY - 44 + bob, 30, 32, outline);
          px(ctx, cx - 14, baseY - 43 + bob, 28, 30, '#1f2428');
          px(ctx, cx - 12, baseY - 41 + bob, 24, 26, '#353a3f');
          px(ctx, cx - 10, baseY - 39 + bob, 20, 8, '#535b63');
          // 흉부 업화 심장 코어 (3단 발광)
          px(ctx, cx - 7, baseY - 35 + bob, 14, 14, '#7a1c1c');
          px(ctx, cx - 5, baseY - 33 + bob, 10, 10, '#d95b16');
          px(ctx, cx - 3, baseY - 31 + bob, 6, 6, '#f2992e');
          px(ctx, cx - 2, baseY - 30 + bob, 4, 4, '#fff7d6');
          // 비늘 흉갑 능선
          px(ctx, cx - 9, baseY - 21 + bob, 18, 2, '#535b63');
          px(ctx, cx - 8, baseY - 17 + bob, 16, 2, '#6e7885');

          // 5) 긴 목 + 뿔 달린 고룡 두개골 머리
          const headY = baseY - 64 + bob + (pose === 'attack' && s === 1 ? 4 : 0);
          px(ctx, cx - 6, baseY - 52 + bob, 12, 12, '#353a3f');
          px(ctx, cx - 9, headY, 19, 14, outline);
          px(ctx, cx - 8, headY + 1, 17, 12, '#535b63');
          px(ctx, cx - 6, headY + 2, 14, 5, '#6e7885');
          // 쌍대뿔 (왕관형 고룡 뿔)
          px(ctx, cx - 13, headY - 9, 5, 11, outline);
          px(ctx, cx - 12, headY - 8, 3, 9, '#e6dec8');
          px(ctx, cx + 9, headY - 9, 5, 11, outline);
          px(ctx, cx + 10, headY - 8, 3, 9, '#e6dec8');
          // 용안(황금-진홍 안광)
          px(ctx, cx - 4, headY + 5, 3, 3, '#c9302c');
          px(ctx, cx + 3, headY + 5, 3, 3, '#c9302c');
          px(ctx, cx - 3, headY + 6, 1, 1, '#fff7d6');
          px(ctx, cx + 4, headY + 6, 1, 1, '#fff7d6');

          // 공격 시 전방 업화 브레스 구강 발광
          if (pose === 'attack' && s === 1) {
            px(ctx, cx + 7, headY + 7, 16, 7, '#d95b16');
            px(ctx, cx + 9, headY + 8, 13, 5, '#f2992e');
            px(ctx, cx + 11, headY + 9, 9, 3, '#fff7d6');
          } else {
            px(ctx, cx - 3, headY + 10, 7, 2, '#d95b16');
          }

          sets[pose].push(c);
          white[pose].push(makeWhiteSilhouette(c));
        }
      });
      actorFrames.ashen_archwyrm_velkor = { frames: sets, white, w: W, h: H, scale: 2.35 };
    }
  }

  // ==========================================================================
  // 3. 나무, 고목, 바위, 묘비, 횃불, 중세 건물 도트 오브젝트 베이킹
  // ==========================================================================
  function bakeEnvironmentProps() {
    // 1) 울창한 다크 판타지 고목 (tree_oak: 60 x 82, 뒤를 지나가면 캐릭터가 가려짐!)
    {
      const { c, ctx } = makeCanvas(60, 82);
      // 뿌리와 굵은 나무 기둥
      px(ctx, 25, 52, 10, 24, '#2c1d12');
      px(ctx, 27, 52, 5, 23, '#3d281a');
      px(ctx, 21, 73, 18, 4, '#23170e');
      // 3단 풍성한 짙은 녹색 픽셀 수관
      const blobs = [
        [30, 38, 22, '#101d11'],
        [20, 34, 15, '#152716'],
        [40, 35, 15, '#152716'],
        [30, 23, 18, '#1b321c'],
        [24, 28, 12, '#234024'],
        [36, 27, 11, '#234024'],
        [29, 17, 11, '#2c4f2d']
      ];
      blobs.forEach(([bx, by, r, col]) => {
        for (let y = -r; y <= r; y += 2) {
          for (let x = -r; x <= r; x += 2) {
            if (x * x + y * y <= r * r) {
              px(ctx, bx + x, by + y, 2, 2, col);
            }
          }
        }
      });
      propSprites.tree_oak = { canvas: c, anchorY: 76, scale: 2.15 };
    }

    // 2) 잿빛 숲 죽은 고목 (tree_dead: 48 x 70)
    {
      const { c, ctx } = makeCanvas(48, 70);
      px(ctx, 21, 38, 7, 27, '#29201b');
      px(ctx, 23, 38, 3, 26, '#3d3028');
      px(ctx, 17, 63, 15, 3, '#1f1814');
      // 뒤틀린 나뭇가지
      for (let i = 0; i < 14; i++) {
        px(ctx, 21 - i, 40 - i, 3, 3, '#29201b');
        px(ctx, 26 + i, 38 - Math.floor(i * 0.9), 3, 3, '#362a23');
      }
      for (let i = 0; i < 8; i++) {
        px(ctx, 23 - Math.floor(i * 0.5), 32 - i * 2, 3, 3, '#362a23');
      }
      // 나무 구멍 음영
      px(ctx, 23, 50, 3, 5, '#0f0b09');
      propSprites.tree_dead = { canvas: c, anchorY: 65, scale: 2.1 };
    }

    // 3) 거친 이끼 바위 (rock: 34 x 28)
    {
      const { c, ctx } = makeCanvas(34, 28);
      px(ctx, 5, 13, 24, 11, '#27272a');
      px(ctx, 7, 8, 19, 14, '#3f3f46');
      px(ctx, 10, 6, 12, 9, '#52525b');
      px(ctx, 11, 7, 7, 3, '#71717a');
      px(ctx, 9, 16, 6, 3, '#1e3a1e'); // 이끼
      propSprites.rock = { canvas: c, anchorY: 23, scale: 2.0 };
    }

    // 4) 잿빛 숲 묘비 (tombstone: 24 x 28)
    {
      const { c, ctx } = makeCanvas(24, 28);
      px(ctx, 6, 7, 12, 17, '#3f3f46');
      px(ctx, 8, 5, 8, 18, '#52525b');
      px(ctx, 11, 9, 2, 8, '#27272a'); // 십자 음각
      px(ctx, 9, 11, 6, 2, '#27272a');
      px(ctx, 5, 22, 14, 3, '#27272a');
      propSprites.tombstone = { canvas: c, anchorY: 24, scale: 1.95 };
    }

    // 5) 고대 유적 기둥 & 광장 중앙 기념비
    {
      const { c, ctx } = makeCanvas(32, 54);
      px(ctx, 8, 42, 16, 8, '#27272a');
      px(ctx, 10, 14, 12, 30, '#3f3f46');
      px(ctx, 12, 14, 5, 29, '#52525b');
      px(ctx, 8, 11, 16, 4, '#52525b');
      px(ctx, 14, 24, 4, 6, '#7f1d1d');
      propSprites.ruin_pillar = { canvas: c, anchorY: 49, scale: 2.1 };
    }

    {
      const { c, ctx } = makeCanvas(44, 58);
      px(ctx, 8, 44, 28, 9, '#2e3136');
      px(ctx, 12, 38, 20, 7, '#3f434a');
      px(ctx, 17, 12, 10, 27, '#525861');
      px(ctx, 19, 8, 6, 5, '#cfa863'); // 황금 검 문양 탑
      px(ctx, 21, 15, 2, 18, '#93c5fd');
      propSprites.monument = { canvas: c, anchorY: 51, scale: 2.15 };
    }

    // 5-B) [Phase C12] 검은 비늘 협곡 거대 고룡 갈비뼈 화석 아치 (wyrm_rib_fossil: 54x44)
    {
      const { c, ctx } = makeCanvas(54, 44);
      px(ctx, 6, 34, 42, 6, 'rgba(9, 11, 8, 0.5)');
      // 아치형 갈비뼈 4쌍
      const ribs = [10, 19, 28, 37];
      ribs.forEach((rx, idx) => {
        const h = idx === 1 || idx === 2 ? 26 : 20;
        const y0 = 36 - h;
        px(ctx, rx, y0, 6, h, '#090b08');
        px(ctx, rx + 1, y0 + 1, 4, h - 2, '#d8ceb8');
        px(ctx, rx + 1, y0 + 1, 2, Math.floor(h * 0.55), '#efe7d6');
      });
      // 척추 베이스 & 현무암 바위
      px(ctx, 7, 30, 40, 8, '#1f2428');
      px(ctx, 9, 31, 36, 5, '#353a3f');
      px(ctx, 11, 32, 32, 2, '#9e8c72');
      propSprites.wyrm_rib_fossil = { canvas: c, anchorY: 38, scale: 2.0 };
    }

    // 6) 중세 석조·목조 건물 3종 (잡화점, 대장간, 창고: 86 x 78)
    function bakeBuilding(roofMain, roofDark, signColor, isForge) {
      const { c, ctx } = makeCanvas(86, 78);
      // 석조 건물 벽체
      px(ctx, 14, 34, 58, 36, '#2e2a25');
      px(ctx, 16, 36, 54, 32, '#3d3730');
      // 목조 기둥 보강재
      px(ctx, 15, 34, 4, 36, '#291b11');
      px(ctx, 41, 34, 4, 36, '#291b11');
      px(ctx, 67, 34, 4, 36, '#291b11');
      px(ctx, 15, 50, 56, 3, '#291b11');

      // 지붕 (경사진 중세 다크 기와)
      for (let i = 0; i < 20; i++) {
        px(ctx, 8 + i, 34 - i, 70 - i * 2, 2, i % 3 === 0 ? roofDark : roofMain);
      }
      px(ctx, 24, 13, 38, 3, '#cfa863');

      // 출입문 & 따뜻한 등불 창문
      px(ctx, 25, 53, 11, 17, '#1c120b');
      px(ctx, 27, 55, 7, 15, '#3b2414');
      // 창문 불빛
      px(ctx, 51, 41, 10, 8, '#1c120b');
      px(ctx, 53, 43, 6, 4, '#f59e0b');
      // 간판
      px(ctx, 24, 41, 13, 6, signColor);
      px(ctx, 26, 43, 9, 2, '#fde047');

      // 대장간일 경우 타오르는 화덕 추가
      if (isForge) {
        px(ctx, 48, 53, 16, 17, '#18181b');
        px(ctx, 51, 58, 10, 9, '#dc2626');
        px(ctx, 53, 60, 6, 6, '#facc15');
      }

      return { canvas: c, anchorY: 70, scale: 2.2 };
    }

    propSprites.building_shop = bakeBuilding('#4a2518', '#2e150d', '#7c2d12', false);
    propSprites.building_forge = bakeBuilding('#27272a', '#18181b', '#991b1b', true);
    propSprites.building_vault = bakeBuilding('#1e293b', '#0f172a', '#1e3a8a', false);

    // 7) 흔들리는 중세 횃불 (3프레임 화염 애니메이션: 18 x 34)
    propSprites.torch = [];
    for (let f = 0; f < 3; f++) {
      const { c, ctx } = makeCanvas(18, 34);
      // 철제 스탠드 기둥
      px(ctx, 7, 15, 4, 16, '#27272a');
      px(ctx, 5, 13, 8, 3, '#52525b');
      // 타오르는 도트 불꽃
      const shift = f === 0 ? -1 : f === 2 ? 1 : 0;
      px(ctx, 5, 7, 8, 6, '#ea580c');
      px(ctx, 6 + shift, 4, 6, 7, '#f97316');
      px(ctx, 7 + shift, 6, 4, 5, '#fef08a');
      px(ctx, 8 - shift, 2, 2, 3, '#fde047');
      propSprites.torch.push(c);
    }
  }

  // ==========================================================================
  // 4. 아이템 / 두루마리 / 스킬 32x32 도트 아이콘 베이킹
  // ==========================================================================
  function getIconCanvas(iconType) {
    const key = typeof iconType === 'string' && iconType.trim() ? iconType.trim() : 'fallback_gem';
    if (iconCache[key]) return iconCache[key];
    const { c, ctx } = makeCanvas(24, 24);

    if (key.startsWith('potion_')) {
      const col =
        key === 'potion_red' || key === 'potion_valor_draught' ? ['#c9302c', '#f2992e'] :
        key === 'potion_orange' ? ['#d95b16', '#f2c94c'] :
        key === 'potion_arcane_tonic' ? ['#7c3aed', '#3b82f6'] :
        key === 'potion_holy' ? ['#f2c94c', '#fff7d6'] :
        ['#22c55e', '#fff7d6'];
      px(ctx, 9, 3, 6, 3, '#b8861b'); // 마개
      px(ctx, 8, 6, 8, 2, '#cfd8e3'); // 유리병 목
      px(ctx, 5, 8, 14, 12, '#090b08');
      px(ctx, 6, 9, 12, 10, col[0]);
      px(ctx, 8, 10, 4, 5, col[1]); // 광택
    } else if (key === 'scroll_arcane_leap') {
      // 비전 도약 강화 서: 황금 봉인 양피지 + 이중 상승 도약 인장
      px(ctx, 4, 3, 16, 18, '#b8861b');
      px(ctx, 5, 4, 14, 16, '#e6dec8');
      px(ctx, 3, 3, 18, 2, '#f2c94c');
      px(ctx, 3, 19, 18, 2, '#f2c94c');
      px(ctx, 7, 7, 10, 10, '#7c3aed');
      px(ctx, 9, 6, 6, 3, '#fff7d6');
      px(ctx, 8, 10, 8, 3, '#f2c94c');
      px(ctx, 10, 13, 4, 3, '#fff7d6');
    } else if (key.startsWith('scroll_')) {
      const seal =
        key === 'scroll_form_imprint' ? '#f2c94c' :
        key === 'scroll_weapon' ? '#ef4444' :
        key === 'scroll_armor' ? '#3b82f6' :
        key === 'scroll_blessed' ? '#eab308' :
        key === 'scroll_poly' ? '#a855f7' :
        key === 'scroll_return' ? '#22c55e' : '#38bdf8';
      px(ctx, 4, 4, 16, 16, '#d6c7a9');
      px(ctx, 5, 5, 14, 14, '#efe4cc');
      px(ctx, 3, 4, 18, 2, '#a16207');
      px(ctx, 3, 18, 18, 2, '#a16207');
      px(ctx, 8, 9, 8, 6, seal);
      px(ctx, 10, 10, 4, 4, '#fffbeb');
    } else if (key === 'mat_abyssal_bone_shard') {
      // 심연 골편: 창백한 아이보리 뼈 파편 + 심연 자색 마력광
      px(ctx, 5, 5, 14, 14, '#2a1d24');
      px(ctx, 6, 6, 12, 12, '#7c3aed');
      for (let i = 0; i < 10; i++) {
        px(ctx, 6 + i, 15 - i, 4, 3, '#e6dec8');
      }
      px(ctx, 10, 8, 5, 4, '#fff7d6');
      px(ctx, 7, 13, 3, 3, '#7c3aed');
    } else if (key === 'sword_bonecarved') {
      // 고대 골각 대검: 아이보리 골각 날 + 암회색 강철 코어 + 진홍 각인
      for (let i = 0; i < 13; i++) {
        px(ctx, 6 + i, 16 - i, 4, 3, '#e6dec8');
        px(ctx, 7 + i, 16 - i, 2, 2, '#fff7d6');
      }
      px(ctx, 9, 11, 4, 2, '#353a3f');
      px(ctx, 4, 14, 8, 2, '#353a3f');
      px(ctx, 7, 14, 2, 2, '#c9302c');
      px(ctx, 3, 18, 4, 3, '#1f2428');
    } else if (key.startsWith('sword_')) {
      const blade =
        key === 'sword_legend' ? '#fde047' :
        key === 'sword_flame' ? '#fb923c' :
        key === 'sword_gold' ? '#facc15' :
        key === 'sword_blue' ? '#60a5fa' : '#cbd5e1';
      for (let i = 0; i < 13; i++) {
        px(ctx, 6 + i, 16 - i, 3, 3, blade);
      }
      px(ctx, 4, 14, 7, 2, '#cfa863');
      px(ctx, 3, 18, 4, 3, '#78350f');
    } else if (key === 'bow_bonecarved') {
      // 고대 골각 장궁: 아이보리 뼈 활대 + 어두운 강철 마디 + 자색 현
      px(ctx, 6, 4, 10, 2, '#e6dec8');
      px(ctx, 15, 6, 3, 12, '#fff7d6');
      px(ctx, 15, 10, 3, 4, '#353a3f');
      px(ctx, 6, 18, 10, 2, '#e6dec8');
      px(ctx, 6, 5, 1, 14, '#7c3aed');
      px(ctx, 5, 11, 14, 2, '#c9302c');
    } else if (key.startsWith('bow_')) {
      const col =
        key === 'bow_legend' ? '#ef4444' :
        key === 'bow_moon' ? '#93c5fd' :
        key === 'bow_fire' ? '#f97316' : '#b45309';
      px(ctx, 6, 4, 10, 2, col);
      px(ctx, 15, 6, 3, 12, col);
      px(ctx, 6, 18, 10, 2, col);
      px(ctx, 6, 5, 1, 14, '#e5e7eb');
      px(ctx, 5, 11, 14, 2, '#fde047');
    } else if (key === 'staff_wraithbone') {
      // 망령골 지팡이: 어두운 강철·골각 대 + 해골 왕관 자색/진홍 마력구
      for (let i = 0; i < 14; i++) {
        px(ctx, 4 + i, 18 - i, 2, 2, i % 3 === 0 ? '#353a3f' : '#e6dec8');
      }
      px(ctx, 14, 3, 7, 7, '#e6dec8');
      px(ctx, 15, 4, 5, 5, '#7c3aed');
      px(ctx, 16, 5, 3, 2, '#c9302c');
    } else if (key.startsWith('staff_')) {
      const orb =
        key === 'staff_legend' ? '#fde047' :
        key === 'staff_purple' ? '#c084fc' :
        key === 'staff_blue' ? '#38bdf8' : '#a855f7';
      for (let i = 0; i < 14; i++) {
        px(ctx, 4 + i, 18 - i, 2, 2, '#78350f');
      }
      px(ctx, 15, 3, 6, 6, orb);
      px(ctx, 17, 4, 2, 2, '#ffffff');
    } else if (key === 'dual_shadowbone') {
      // 암골 쌍검: 아이보리 골각 칼날 + 어두운 흑철 등날 + 진홍 자루
      for (let i = 0; i < 12; i++) {
        px(ctx, 4 + i, 16 - i, 2, 2, '#fff7d6');
        px(ctx, 5 + i, 17 - i, 1, 1, '#353a3f');
        px(ctx, 8 + i, 17 - i, 2, 2, '#e6dec8');
      }
      px(ctx, 3, 17, 3, 3, '#c9302c');
      px(ctx, 7, 18, 3, 3, '#353a3f');
    } else if (key.startsWith('dual_')) {
      const col =
        key === 'dual_legend' ? '#fde047' :
        key === 'dual_purple' ? '#c084fc' :
        key === 'dual_red' ? '#f87171' : '#94a3b8';
      for (let i = 0; i < 12; i++) {
        px(ctx, 4 + i, 16 - i, 2, 2, col);
        px(ctx, 8 + i, 17 - i, 2, 2, col);
      }
      px(ctx, 3, 17, 3, 3, '#cfa863');
      px(ctx, 7, 18, 3, 3, '#cfa863');
    } else if (key === 'mat_black_wyrm_scale') {
      // 검은 고룡 비늘: 흑요석 비늘 + 심홍 테두리 광택
      px(ctx, 6, 4, 12, 15, '#1f2428');
      px(ctx, 7, 5, 10, 12, '#353a3f');
      px(ctx, 8, 7, 8, 7, '#7a1c1c');
      px(ctx, 10, 8, 4, 4, '#d95b16');
      px(ctx, 9, 17, 6, 3, '#141816');
    } else if (key === 'mat_archwyrm_flame_heart') {
      // 고룡의 업화 심장: 검붉은 암맥 속 백열 업화 코어
      px(ctx, 5, 5, 14, 14, '#7a1c1c');
      px(ctx, 7, 6, 10, 11, '#d95b16');
      px(ctx, 8, 8, 8, 7, '#f2992e');
      px(ctx, 10, 9, 4, 4, '#fff7d6');
    } else if (key === 'helm_wyrmscale') {
      // 고룡 비늘 투구: 쌍뿔 + 흑비늘 면갑 + 화염 안광
      px(ctx, 4, 3, 3, 6, '#f2c94c');
      px(ctx, 17, 3, 3, 6, '#f2c94c');
      px(ctx, 5, 6, 14, 13, '#353a3f');
      px(ctx, 7, 8, 10, 9, '#1f2428');
      px(ctx, 8, 11, 8, 3, '#d95b16');
      px(ctx, 10, 12, 4, 1, '#fff7d6');
    } else if (key === 'helm_ancient_skull') {
      // 고대 해골 투구: 아이보리 해골 면갑 + 흑철 테두리 + 진홍 안광
      px(ctx, 4, 5, 16, 14, '#353a3f');
      px(ctx, 6, 6, 12, 11, '#e6dec8');
      px(ctx, 8, 7, 8, 4, '#fff7d6');
      px(ctx, 7, 11, 3, 3, '#c9302c');
      px(ctx, 14, 11, 3, 3, '#c9302c');
      px(ctx, 9, 15, 6, 3, '#1f2428');
    } else if (key.startsWith('helm_')) {
      const col =
        key === 'helm_crown' ? '#facc15' :
        key === 'helm_gold' ? '#eab308' :
        key === 'helm_hood' ? '#581c87' :
        key === 'helm_leather' ? '#166534' : '#94a3b8';
      px(ctx, 5, 6, 14, 13, col);
      px(ctx, 8, 12, 8, 4, '#0f172a');
    } else if (key === 'armor_wyrmscale') {
      // 고룡 비늘 갑주: 흑비늘 판금 + 황금 견갑 + 업화 코어
      px(ctx, 4, 4, 16, 16, '#1f2428');
      px(ctx, 5, 5, 14, 14, '#353a3f');
      px(ctx, 4, 4, 4, 4, '#f2c94c');
      px(ctx, 16, 4, 4, 4, '#f2c94c');
      px(ctx, 9, 7, 6, 6, '#d95b16');
      px(ctx, 10, 8, 4, 4, '#f2c94c');
    } else if (key === 'sub_archwyrm_aegis') {
      // 업화 심장 수호부: 황금 테두리 흑비늘 수호 방패 + 불꽃 심장
      px(ctx, 5, 4, 14, 15, '#b8861b');
      px(ctx, 6, 5, 12, 13, '#1f2428');
      px(ctx, 8, 7, 8, 8, '#d95b16');
      px(ctx, 10, 8, 4, 5, '#fff7d6');
    } else if (key === 'armor_ancient_bone') {
      // 고대 골갑: 어두운 강철 프레임 + 아이보리 흉골 갑주 + 자색 코어
      px(ctx, 5, 4, 14, 16, '#1f2428');
      px(ctx, 6, 5, 12, 14, '#353a3f');
      px(ctx, 7, 6, 10, 3, '#fff7d6');
      px(ctx, 7, 10, 10, 2, '#e6dec8');
      px(ctx, 8, 13, 8, 2, '#e6dec8');
      px(ctx, 10, 8, 4, 5, '#7c3aed');
    } else if (key.startsWith('armor_')) {
      const col =
        key === 'armor_legend' ? '#b91c1c' :
        key === 'armor_hero' ? '#7e22ce' :
        key === 'armor_gold' ? '#ca8a04' :
        key === 'armor_robe' ? '#3b0764' :
        key === 'armor_leather' ? '#166534' : '#64748b';
      px(ctx, 5, 4, 14, 16, col);
      px(ctx, 8, 6, 8, 4, '#fde047');
    } else if (key.startsWith('shield_')) {
      const col = key === 'shield_gold' ? '#eab308' : '#94a3b8';
      px(ctx, 5, 4, 14, 15, '#475569');
      px(ctx, 7, 6, 10, 11, col);
      px(ctx, 11, 8, 2, 7, '#cfa863');
    } else if (key.startsWith('cloak_') || key.startsWith('boots_')) {
      const col =
        key === 'cloak_red' ? '#b91c1c' :
        key === 'cloak_purple' ? '#6b21a8' :
        key === 'boots_dark' ? '#3f3f46' : '#15803d';
      px(ctx, 6, 4, 12, 16, col);
      px(ctx, 8, 4, 8, 3, '#cfa863');
    } else if (key.startsWith('skill_')) {
      // 직업 전용 스킬 아이콘
      const bg =
        key === 'skill_knight' ? '#b45309' :
        key === 'skill_elf' ? '#15803d' :
        key === 'skill_wizard' ? '#b91c1c' : '#6b21a8';
      px(ctx, 2, 2, 20, 20, bg);
      px(ctx, 5, 5, 14, 14, '#fef08a');
      px(ctx, 8, 8, 8, 8, '#ffffff');
    } else if (key === 'gold') {
      // 크로니아 금화 동전 더미
      px(ctx, 5, 12, 14, 7, '#ca8a04');
      px(ctx, 7, 8, 10, 8, '#facc15');
      px(ctx, 9, 10, 5, 3, '#fef9c3');
    } else {
      // 미등록 아이템 아이콘 안전 폴백 (전리품 보석 주머니 도트)
      px(ctx, 7, 5, 10, 3, '#cfa863');
      px(ctx, 5, 8, 14, 11, '#581c87');
      px(ctx, 7, 9, 10, 9, '#9333ea');
      px(ctx, 9, 11, 5, 4, '#f0abfc');
      px(ctx, 10, 12, 2, 2, '#ffffff');
    }

    iconCache[key] = c;
    return c;
  }

  function init() {
    if (initialized) return;
    bakeAllTiles();
    bakeCliffStamps();
    bakeGroundDecorStamps();
    bakeClassPortraits();
    bakeAllContactShadows();
    bakeAllActors();
    bakeEnvironmentProps();
    initialized = true;
  }

  function getContactShadowSprite(tierOrRx = 'standard') {
    init();
    if (typeof tierOrRx === 'string' && contactShadowSprites[tierOrRx]) {
      return contactShadowSprites[tierOrRx];
    }
    const rx = Number(tierOrRx) || 19;
    if (rx >= 28) return contactShadowSprites.boss;
    if (rx >= 21.5) return contactShadowSprites.large;
    if (rx >= 17) return contactShadowSprites.standard;
    if (rx >= 13) return contactShadowSprites.small;
    return contactShadowSprites.companion;
  }

  function resolveFallbackActorKey(rawKey) {
    const lower = String(rawKey || '').toLowerCase();
    if (/(archer|bow|ranger|sniper)/.test(lower)) return 'skeleton_archer';
    if (/(wiz|mage|necro|warlock|shaman|imp)/.test(lower)) return 'ash_necromancer';
    if (/(golem|giant|titan|colossus)/.test(lower)) return 'stone_golem';
    if (/(bear|wolf|beast|hound|fang)/.test(lower)) return 'wolf_kin';
    return 'orc_warrior';
  }

  function hasCustomActorSprite(actorKey) {
    const key = typeof actorKey === 'string' && actorKey.trim() ? actorKey.trim() : '';
    return CUSTOM_C12_ACTOR_KEYS.has(key);
  }

  function getActorSprite(actorKey) {
    init();
    const key = typeof actorKey === 'string' && actorKey.trim() ? actorKey.trim() : '';
    const resolvedKey = LEGACY_ACTOR_MAP[key] || key;
    if (actorFrames[resolvedKey]) {
      return actorFrames[resolvedKey];
    }
    const fallbackKey = resolveFallbackActorKey(resolvedKey);
    return actorFrames[fallbackKey] || actorFrames.orc_warrior || actorFrames.knight;
  }

  function getPropSprite(propType) {
    init();
    if (propSprites[propType]) return propSprites[propType];
    const decor = decorPropSprites[propType];
    return Array.isArray(decor) ? decor[0] : undefined;
  }

  function getDecorPropSprite(propType, variant = 0) {
    init();
    const list = decorPropSprites[propType];
    if (Array.isArray(list) && list.length > 0) {
      return list[Math.abs(Number(variant) | 0) % list.length];
    }
    return propSprites[propType] || null;
  }

  function getCliffSprite(kind = 'cliff_front', mask = 1, variant = 0) {
    init();
    const v4 = Math.abs(Number(variant) | 0) % 4;
    const v2 = v4 % 2;
    if (kind === 'cliff_front') {
      return cliffSprites[`cliff_front_${v4}`] || cliffSprites.cliff_front_0;
    }
    if (kind === 'cliff_edge') {
      const side = (Number(mask) & 4) ? 'w' : 'e';
      return cliffSprites[`cliff_edge_${side}_${v2}`] || cliffSprites.cliff_edge_w_0;
    }
    return cliffSprites[`cliff_ridge_${v2}`] || cliffSprites.cliff_ridge_0;
  }

  function getTileSprite(tileCode, x, y, tileset = '') {
    init();
    const h = (((x | 0) * 73856093) ^ ((y | 0) * 19349663)) >>> 0;
    const v = h % 4;
    if (tileCode === 0) {
      if (tileset === 'valley_ruins' && tileSprites[`valley_0_${v}`]) {
        return tileSprites[`valley_0_${v}`];
      }
      if (tileset === 'hellfire_waste' && tileSprites[`hellfire_0_${v}`]) {
        return tileSprites[`hellfire_0_${v}`];
      }
      if (tileset === 'basalt_canyon' && tileSprites[`basalt_0_${v}`]) {
        return tileSprites[`basalt_0_${v}`];
      }
      if (tileset === 'volcanic_lair' && tileSprites[`volcanic_0_${v}`]) {
        return tileSprites[`volcanic_0_${v}`];
      }
    } else if (tileCode === 2 && tileset === 'basalt_canyon' && tileSprites[`basalt_2_${v}`]) {
      return tileSprites[`basalt_2_${v}`];
    } else if (tileCode === 3 && tileset === 'volcanic_lair' && tileSprites[`volcanic_3_${v}`]) {
      return tileSprites[`volcanic_3_${v}`];
    }
    return tileSprites[`${tileCode}_${v}`] || tileSprites['0_0'];
  }

  function getClassPortraitCanvas(classId = 'knight') {
    init();
    const clean = String(classId || 'knight').trim().toLowerCase();
    return classPortraitSprites[clean] || classPortraitSprites.knight;
  }

  function drawClassPortrait(canvasEl, classId = 'knight') {
    if (!canvasEl || typeof canvasEl.getContext !== 'function') return false;
    init();
    const src = getClassPortraitCanvas(classId);
    if (!src) return false;
    const ctx = canvasEl.getContext('2d');
    if (!ctx) return false;
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, canvasEl.width, canvasEl.height);
    ctx.drawImage(src, 0, 0, canvasEl.width, canvasEl.height);
    return true;
  }

  // UI 캔버스에 아이콘/아바타 그리기 헬퍼
  function drawIconToCanvas(canvasEl, iconType) {
    if (!canvasEl) return;
    init();
    const src = getIconCanvas(iconType);
    const ctx = canvasEl.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, canvasEl.width, canvasEl.height);
    ctx.drawImage(src, 0, 0, canvasEl.width, canvasEl.height);
  }

  function drawActorPortrait(canvasEl, actorKey) {
    if (!canvasEl) return;
    init();
    const actor = getActorSprite(actorKey);
    const frame = actor.frames.idle[0];
    const ctx = canvasEl.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, canvasEl.width, canvasEl.height);
    ctx.drawImage(frame, 0, 0, canvasEl.width, canvasEl.height);
  }

  // ==========================================================================
  // 5. Phase C10: 6단계 레벨별 전술 형상(Tactical Forms) 오프스크린 베이킹 & 가속 잔상 연출
  // ==========================================================================
  const TACTICAL_FORM_VISUAL_SPECS = {
    form_vanguard_recruit: {
      scale: 1.95,
      hudOffsetY: 70,
      outline: '#090b08',
      armorDark: '#353a3f',
      armorMain: '#6e7885',
      armorLight: '#9aa6b5',
      trim: '#a66d46',
      eye: '#fff7d6',
      cape: '#2d3554',
      weapon: '#cfd8e3',
      aura: '#9aa6b5',
      bgTop: '#1f2428',
      bgBot: '#090b08'
    },
    form_iron_hound: {
      scale: 1.95,
      hudOffsetY: 66,
      outline: '#090b08',
      armorDark: '#1f2428',
      armorMain: '#535b63',
      armorLight: '#9aa6b5',
      trim: '#d95b16',
      eye: '#f2992e',
      cape: '#241b14',
      weapon: '#cfd8e3',
      aura: '#f2992e',
      bgTop: '#241b14',
      bgBot: '#090b08'
    },
    form_ashen_stalker: {
      scale: 2.0,
      hudOffsetY: 72,
      outline: '#090b08',
      armorDark: '#1f2428',
      armorMain: '#353a3f',
      armorLight: '#535b63',
      trim: '#3b82f6',
      eye: '#3b82f6',
      cape: '#535b63',
      weapon: '#cfd8e3',
      aura: '#3b82f6',
      bgTop: '#1f2428',
      bgBot: '#090b08'
    },
    form_crimson_warden: {
      scale: 2.05,
      hudOffsetY: 76,
      outline: '#090b08',
      armorDark: '#2a1d24',
      armorMain: '#7a1c1c',
      armorLight: '#c9302c',
      trim: '#f2c94c',
      eye: '#fff7d6',
      cape: '#7a1c1c',
      weapon: '#cfd8e3',
      aura: '#c9302c',
      bgTop: '#2a1d24',
      bgBot: '#090b08'
    },
    form_abyss_reaper: {
      scale: 2.12,
      hudOffsetY: 82,
      outline: '#090b08',
      armorDark: '#090b08',
      armorMain: '#141816',
      armorLight: '#2d3554',
      trim: '#7c3aed',
      eye: '#3b82f6',
      cape: '#2a1d24',
      weapon: '#3b82f6',
      aura: '#7c3aed',
      bgTop: '#2a1d24',
      bgBot: '#090b08'
    },
    form_valtra_archon: {
      scale: 2.16,
      hudOffsetY: 84,
      outline: '#090b08',
      armorDark: '#b8861b',
      armorMain: '#e6dec8',
      armorLight: '#fff7d6',
      trim: '#f2c94c',
      eye: '#3b82f6',
      cape: '#2d3554',
      weapon: '#fff7d6',
      aura: '#f2c94c',
      bgTop: '#3b2d20',
      bgBot: '#141816'
    }
  };

  function canBakeDomCanvas() {
    if (typeof document === 'undefined' || typeof document?.createElement !== 'function') {
      return false;
    }
    try {
      const probe = document.createElement('canvas');
      const pCtx = probe && typeof probe.getContext === 'function' ? probe.getContext('2d') : null;
      return Boolean(pCtx && typeof pCtx.fillRect === 'function');
    } catch (_) {
      return false;
    }
  }

  function paintTacticalFormFrame(ctx, formId, sp, pose, stepIdx) {
    const cx = 21;
    const baseY = 42;
    let legL = 0;
    let legR = 0;
    let bobY = 0;
    if (pose === 'walk') {
      const cycle = [
        { l: -2, r: 2, b: -1 },
        { l: 0, r: 0, b: 0 },
        { l: 2, r: -2, b: -1 },
        { l: 0, r: 0, b: 0 }
      ][stepIdx % 4];
      legL = cycle.l;
      legR = cycle.r;
      bobY = cycle.b;
    } else if (pose === 'idle') {
      bobY = stepIdx % 2 === 1 ? -1 : 0;
    } else if (pose === 'attack' || pose === 'cast') {
      legL = -1;
      legR = 2;
      bobY = stepIdx === 1 ? 1 : 0;
    }

    const crouch = formId === 'form_iron_hound' ? 3 : 0;
    const ty = baseY - 21 + bobY + crouch;

    // 1) 등 뒤 날개 후광(Lv.60 집행관 화신) 또는 전술 망토 자락
    if (formId === 'form_valtra_archon') {
      const spread = pose === 'attack' || pose === 'cast' ? 2 : stepIdx % 2;
      px(ctx, cx - 15 - spread, ty - 7, 7, 2, '#f2c94c');
      px(ctx, cx - 17 - spread, ty - 4, 9, 2, '#fff7d6');
      px(ctx, cx - 14 - spread, ty - 1, 7, 2, '#3b82f6');
      px(ctx, cx + 9 + spread, ty - 7, 7, 2, '#f2c94c');
      px(ctx, cx + 9 + spread, ty - 4, 9, 2, '#fff7d6');
      px(ctx, cx + 8 + spread, ty - 1, 7, 2, '#3b82f6');
    }

    if (formId !== 'form_iron_hound') {
      const capeShift = pose === 'walk' ? (stepIdx % 2 === 0 ? -2 : -1) : -1;
      ctx.globalAlpha = formId === 'form_ashen_stalker' ? 0.68 : 1;
      px(ctx, cx - 8 + capeShift, ty, 10, 15, sp.outline);
      px(ctx, cx - 7 + capeShift, ty + 1, 8, 13, sp.cape);
      ctx.globalAlpha = 1;
    }

    // 2) 하체·각반 (잿빛 망령 추적자는 하단 망령 테이퍼)
    if (formId === 'form_ashen_stalker') {
      ctx.globalAlpha = 0.78;
      px(ctx, cx - 5, baseY - 10 + bobY, 11, 7, sp.armorDark);
      px(ctx, cx - 3 + legL, baseY - 4 + bobY, 3, 3, sp.armorMain);
      px(ctx, cx + 1 + legR, baseY - 4 + bobY, 3, 3, sp.armorMain);
      ctx.globalAlpha = 1;
    } else {
      px(ctx, cx - 5 + legL, baseY - 9, 4, 9, sp.outline);
      px(ctx, cx + 1 + legR, baseY - 9, 4, 9, sp.outline);
      px(ctx, cx - 4 + legL, baseY - 8, 3, 6, sp.armorDark);
      px(ctx, cx + 2 + legR, baseY - 8, 3, 6, sp.armorDark);
      px(ctx, cx - 4 + legL, baseY - 3, 3, 2, sp.armorLight);
      px(ctx, cx + 2 + legR, baseY - 3, 3, 2, sp.armorLight);
    }

    // 3) 흉갑 & 중갑 견갑
    px(ctx, cx - 6, ty - 1, 13, 14, sp.outline);
    px(ctx, cx - 5, ty, 11, 12, sp.armorDark);
    px(ctx, cx - 4, ty + 1, 9, 9, sp.armorMain);
    px(ctx, cx - 3, ty + 2, 7, 3, sp.armorLight);
    px(ctx, cx - 2, ty + 5, 5, 2, sp.trim);

    // 견갑 실루엣 (티어별 차별화)
    if (formId === 'form_abyss_reaper' || formId === 'form_valtra_archon' || formId === 'form_crimson_warden') {
      px(ctx, cx - 9, ty - 2, 5, 6, sp.outline);
      px(ctx, cx + 5, ty - 2, 5, 6, sp.outline);
      px(ctx, cx - 8, ty - 1, 3, 4, sp.armorLight);
      px(ctx, cx + 6, ty - 1, 3, 4, sp.armorLight);
      px(ctx, cx - 8, ty - 3, 2, 2, sp.trim);
      px(ctx, cx + 7, ty - 3, 2, 2, sp.trim);
    } else {
      px(ctx, cx - 8, ty, 4, 4, sp.outline);
      px(ctx, cx + 5, ty, 4, 4, sp.outline);
      px(ctx, cx - 7, ty + 1, 2, 2, sp.armorLight);
      px(ctx, cx + 6, ty + 1, 2, 2, sp.armorLight);
    }

    // 4) 투구 · 안광 실루엣 (6단계 고유 식별)
    const hy = ty - 10;
    if (formId === 'form_vanguard_recruit') {
      // 경량 철제 파수병 반투구
      px(ctx, cx - 5, hy, 11, 10, sp.outline);
      px(ctx, cx - 4, hy + 1, 9, 7, sp.armorMain);
      px(ctx, cx - 3, hy + 1, 7, 3, sp.armorLight);
      px(ctx, cx - 3, hy + 5, 7, 2, '#141816');
      px(ctx, cx + 1, hy + 5, 2, 2, sp.eye);
    } else if (formId === 'form_iron_hound') {
      // 낮고 날렵한 강철 야수(사냥개) 투구 + 전방 주둥이 바이저
      px(ctx, cx - 5, hy + 1, 13, 9, sp.outline);
      px(ctx, cx - 4, hy - 2, 3, 3, sp.armorDark);
      px(ctx, cx + 1, hy - 2, 3, 3, sp.armorDark);
      px(ctx, cx - 4, hy + 2, 10, 7, sp.armorMain);
      px(ctx, cx + 3, hy + 4, 5, 4, sp.armorLight);
      px(ctx, cx + 1, hy + 4, 3, 2, sp.eye);
    } else if (formId === 'form_ashen_stalker') {
      // 잿빛 망령 깊은 후드 + 청색 안광
      px(ctx, cx - 5, hy - 1, 11, 11, sp.outline);
      px(ctx, cx - 4, hy, 9, 9, sp.armorLight);
      px(ctx, cx - 3, hy + 3, 7, 6, '#090b08');
      px(ctx, cx - 1, hy + 5, 2, 2, '#3b82f6');
      px(ctx, cx + 2, hy + 5, 2, 2, '#fff7d6');
    } else if (formId === 'form_crimson_warden') {
      // 진홍 깃 장식 중갑 투구 + 붉은 투기 테두리
      px(ctx, cx - 2, hy - 5, 6, 5, '#7a1c1c');
      px(ctx, cx - 1, hy - 6, 4, 4, '#c9302c');
      px(ctx, cx - 5, hy, 11, 10, sp.outline);
      px(ctx, cx - 4, hy + 1, 9, 8, sp.armorMain);
      px(ctx, cx - 3, hy + 2, 7, 3, sp.armorLight);
      px(ctx, cx - 3, hy + 5, 7, 2, '#090b08');
      px(ctx, cx - 2, hy + 5, 2, 2, '#f2c94c');
      px(ctx, cx + 2, hy + 5, 2, 2, '#fff7d6');
      // 진홍 방패
      px(ctx, cx - 10, ty + 1, 5, 10, sp.outline);
      px(ctx, cx - 9, ty + 2, 3, 8, '#c9302c');
      px(ctx, cx - 8, ty + 4, 2, 4, '#f2c94c');
    } else if (formId === 'form_abyss_reaper') {
      // Lv.52 상징: 칠흑 판금 뿔 투구 + 강렬한 청백색·자색 안광
      px(ctx, cx - 8, hy - 5, 3, 6, '#090b08');
      px(ctx, cx - 7, hy - 4, 2, 4, '#6e7885');
      px(ctx, cx + 6, hy - 5, 3, 6, '#090b08');
      px(ctx, cx + 6, hy - 4, 2, 4, '#9aa6b5');
      px(ctx, cx - 5, hy, 11, 10, '#090b08');
      px(ctx, cx - 4, hy + 1, 9, 8, '#141816');
      px(ctx, cx - 3, hy + 2, 7, 2, '#2d3554');
      // 청백색 코어 + 비전 자색 안광 트레일
      px(ctx, cx - 3, hy + 5, 3, 2, '#7c3aed');
      px(ctx, cx + 1, hy + 5, 4, 2, '#3b82f6');
      px(ctx, cx - 2, hy + 5, 2, 1, '#fff7d6');
      px(ctx, cx + 2, hy + 5, 2, 1, '#fff7d6');
    } else {
      // Lv.60 상징: 발트라 집행관 화신 — 백금·황금 성광 왕관 투구
      px(ctx, cx - 5, hy - 4, 11, 4, '#b8861b');
      px(ctx, cx - 5, hy - 5, 2, 3, '#f2c94c');
      px(ctx, cx - 1, hy - 7, 3, 5, '#fff7d6');
      px(ctx, cx + 4, hy - 5, 2, 3, '#f2c94c');
      px(ctx, cx - 5, hy, 11, 10, sp.outline);
      px(ctx, cx - 4, hy + 1, 9, 8, '#fff7d6');
      px(ctx, cx - 3, hy + 3, 7, 5, '#f2c94c');
      px(ctx, cx - 3, hy + 5, 7, 2, '#141816');
      px(ctx, cx - 2, hy + 5, 2, 2, '#3b82f6');
      px(ctx, cx + 2, hy + 5, 2, 2, '#fff7d6');
    }

    // 5) 티어별 무장 & 고속 타격 궤적
    const isStrike = (pose === 'attack' || pose === 'cast') && (stepIdx === 1 || stepIdx === 2);
    if (formId === 'form_iron_hound') {
      // 강철 전투 장갑 클로
      const reach = isStrike ? 6 : 0;
      px(ctx, cx + 5 + reach, ty + 3, 6, 3, '#9aa6b5');
      px(ctx, cx + 9 + reach, ty + 2, 4, 1, '#fff7d6');
      px(ctx, cx + 9 + reach, ty + 5, 4, 1, '#f2992e');
    } else if (formId === 'form_ashen_stalker') {
      // 망령 쌍단검
      const reach = isStrike ? 6 : 0;
      px(ctx, cx + 5 + reach, ty + 2, 8, 2, '#cfd8e3');
      px(ctx, cx + 6 + reach, ty + 5, 7, 2, '#3b82f6');
    } else {
      // 파수검 / 수호대검 / 심연 사신대검 / 집행관 성광대검
      const bladeLen =
        formId === 'form_abyss_reaper' || formId === 'form_valtra_archon'
          ? 14
          : formId === 'form_crimson_warden'
            ? 12
            : 9;
      if (!isStrike) {
        px(ctx, cx + 5, ty + 5, 4, 2, '#f2c94c');
        for (let i = 0; i < bladeLen; i += 1) {
          const bx = cx + 7 + Math.floor(i * 0.45);
          const by = ty + 4 - i;
          px(ctx, bx, by, 3, 2, sp.weapon);
          if (formId === 'form_abyss_reaper' && i % 2 === 0) {
            px(ctx, bx - 1, by, 2, 2, '#7c3aed');
          } else if (formId === 'form_valtra_archon' && i % 2 === 0) {
            px(ctx, bx - 1, by, 2, 2, '#f2c94c');
          }
        }
      } else {
        px(ctx, cx + 5, ty + 4, 4, 4, '#f2c94c');
        px(ctx, cx + 7, ty + 4, bladeLen + 2, 3, sp.weapon);
        px(ctx, cx + 11, ty - 3, 5, 11, sp.aura);
        px(ctx, cx + 14, ty - 1, 3, 7, '#fff7d6');
      }
    }
  }

  function bakeSingleTacticalForm(formId) {
    const sp = TACTICAL_FORM_VISUAL_SPECS[formId] || TACTICAL_FORM_VISUAL_SPECS.form_vanguard_recruit;
    const W = 44;
    const H = 48;
    const frames = { idle: [], walk: [], attack: [], cast: [], hit: [] };
    const white = { idle: [], walk: [], attack: [], cast: [], hit: [] };
    const crimson = { idle: [], walk: [], attack: [], cast: [], hit: [] };

    const buildPose = (poseKey, count, paintPose = poseKey) => {
      for (let i = 0; i < count; i += 1) {
        const { c, ctx } = makeCanvas(W, H);
        paintTacticalFormFrame(ctx, formId, sp, paintPose, i);
        frames[poseKey].push(c);
        white[poseKey].push(makeTintedSilhouette(c, '#fff7d6'));
        crimson[poseKey].push(makeTintedSilhouette(c, '#c9302c'));
      }
    };

    buildPose('idle', 2, 'idle');
    buildPose('walk', 4, 'walk');
    buildPose('attack', 4, 'attack');
    buildPose('cast', 4, 'cast');
    buildPose('hit', 2, 'idle');

    // 48x48 도감용 다크 판타지 프리뷰 스탬프
    const { c: pCanvas, ctx: pCtx } = makeCanvas(48, 48);
    px(pCtx, 0, 0, 48, 48, '#090b08');
    px(pCtx, 1, 1, 46, 23, sp.bgTop);
    px(pCtx, 1, 24, 46, 23, sp.bgBot);
    pCtx.drawImage(frames.idle[0], 2, 2, 44, 44);
    px(pCtx, 0, 0, 48, 1, sp.trim);
    px(pCtx, 0, 47, 48, 1, '#4a2c1d');
    px(pCtx, 0, 0, 1, 48, sp.trim);
    px(pCtx, 47, 0, 1, 48, '#4a2c1d');

    return {
      formId,
      frames,
      white,
      crimson,
      portrait: pCanvas,
      w: W,
      h: H,
      scale: sp.scale,
      hudOffsetY: sp.hudOffsetY,
      spec: sp
    };
  }

  function getTacticalFormSprite(formId) {
    const key = TACTICAL_FORM_VISUAL_SPECS[formId] ? formId : 'form_vanguard_recruit';
    if (!canBakeDomCanvas()) {
      const sp = TACTICAL_FORM_VISUAL_SPECS[key];
      return {
        formId: key,
        frames: null,
        portrait: null,
        w: 44,
        h: 48,
        scale: sp.scale,
        hudOffsetY: sp.hudOffsetY,
        spec: sp
      };
    }
    if (!tacticalFormSprites[key]) {
      tacticalFormSprites[key] = bakeSingleTacticalForm(key);
    }
    return tacticalFormSprites[key];
  }

  function drawTacticalFormActor(ctx, formId, stateName = 'idle', frameIdx = 0, drawX = 0, drawY = 0, opts = {}) {
    if (!ctx) return false;
    const key = TACTICAL_FORM_VISUAL_SPECS[formId] ? formId : null;
    if (!key) return false;

    const spr = getTacticalFormSprite(key);
    const sp = spr.spec;
    const snapX = Math.round(Number(drawX) || 0);
    const snapY = Math.round(Number(drawY) || 0);
    const facingSign = opts.direction === 'left' || Number(opts.facing) < 0 ? -1 : 1;
    const powerSave = Boolean(opts.powerSave);
    const worldTime = Number(opts.worldTime) || 0;

    // 티어별 오라·아지랑이·성광 후광 (절전 모드 시 생략)
    if (!powerSave && typeof ctx.fillRect === 'function') {
      if (key === 'form_crimson_warden') {
        ctx.save?.();
        ctx.globalAlpha = 0.24;
        px(ctx, snapX - 18, snapY - 52, 36, 48, '#c9302c');
        ctx.restore?.();
      } else if (key === 'form_abyss_reaper') {
        ctx.save?.();
        for (let m = 0; m < 4; m += 1) {
          const phase = worldTime * 3.4 + m * 1.57;
          const mx = snapX + Math.round(Math.sin(phase) * 16);
          const my = snapY - 12 - Math.round(((phase * 9) % 46));
          ctx.globalAlpha = 0.62;
          px(ctx, mx - 1, my - 1, 3, 3, m % 2 === 0 ? '#7c3aed' : '#3b82f6');
          px(ctx, mx, my, 1, 1, '#fff7d6');
        }
        ctx.restore?.();
      } else if (key === 'form_valtra_archon') {
        ctx.save?.();
        const pulse = Math.round(Math.sin(worldTime * 4.2) * 3);
        ctx.globalAlpha = 0.32;
        px(ctx, snapX - 24 - pulse, snapY - 56, 10, 22, '#f2c94c');
        px(ctx, snapX + 14 + pulse, snapY - 56, 10, 22, '#f2c94c');
        ctx.globalAlpha = 0.55;
        px(ctx, snapX - 6, snapY - 72 - pulse, 12, 3, '#fff7d6');
        ctx.restore?.();
      }
    }

    const normPose =
      stateName === 'move' || stateName === 'walk'
        ? 'walk'
        : stateName === 'attack'
          ? 'attack'
          : stateName === 'cast'
            ? 'cast'
            : stateName === 'hit' || stateName === 'hurt'
              ? 'hit'
              : 'idle';

    if (spr.frames && typeof ctx.drawImage === 'function') {
      const list = spr.frames[normPose] || spr.frames.idle;
      const idx = Math.abs(Number(frameIdx) | 0) % list.length;
      const img = list[idx];
      const w = Math.round(spr.w * spr.scale);
      const h = Math.round(spr.h * spr.scale);

      ctx.save?.();
      ctx.imageSmoothingEnabled = false;
      ctx.translate(snapX, snapY + 10);
      if (facingSign < 0) ctx.scale(-1, 1);
      ctx.drawImage(img, Math.round(-w * 0.5), -h, w, h);

      const flashAlpha = Number(opts.flashAlpha) || 0;
      if (flashAlpha > 0.01) {
        const maskSet = opts.tintColor === '#c9302c' ? spr.crimson : spr.white;
        const maskImg = maskSet?.[normPose]?.[idx] || spr.white.idle[0];
        ctx.globalAlpha = Math.min(0.92, flashAlpha);
        ctx.drawImage(maskImg, Math.round(-w * 0.5), -h, w, h);
      }
      ctx.restore?.();
      return true;
    }

    if (typeof ctx.fillRect === 'function') {
      const boxW = 24;
      const boxH = key === 'form_iron_hound' ? 46 : 56;
      ctx.fillStyle = '#090b08';
      ctx.fillRect(snapX - 13, snapY - boxH - 1, boxW + 2, boxH + 2);
      ctx.fillStyle = sp.armorMain;
      ctx.fillRect(snapX - 12, snapY - boxH, boxW, boxH);
      ctx.fillStyle = sp.eye;
      ctx.fillRect(snapX + facingSign * 4 - 2, snapY - boxH + 8, 4, 3);
      return true;
    }
    return false;
  }

  function drawTacticalFormPortrait(canvasEl, formId) {
    if (!canvasEl || typeof canvasEl.getContext !== 'function') return false;
    const spr = getTacticalFormSprite(formId);
    const ctx = canvasEl.getContext('2d');
    if (!ctx) return false;
    ctx.imageSmoothingEnabled = false;
    if (typeof ctx.clearRect === 'function') {
      ctx.clearRect(0, 0, canvasEl.width, canvasEl.height);
    }
    if (spr.portrait && typeof ctx.drawImage === 'function') {
      ctx.drawImage(spr.portrait, 0, 0, canvasEl.width, canvasEl.height);
      return true;
    }
    if (typeof ctx.fillRect === 'function') {
      ctx.fillStyle = spr.spec.bgTop;
      ctx.fillRect(0, 0, canvasEl.width, canvasEl.height);
      ctx.fillStyle = spr.spec.armorMain;
      ctx.fillRect(12, 10, 24, 30);
      ctx.fillStyle = spr.spec.eye;
      ctx.fillRect(20, 16, 8, 3);
      return true;
    }
    return false;
  }

  function drawHasteVisualEffects(ctx, opts = {}) {
    if (!ctx || opts.powerSave) return false;
    const hasteTier = Number(opts.hasteTier) || 0;
    if (hasteTier <= 0) return false;
    if (typeof ctx.fillRect !== 'function') return false;

    const drawX = Math.round(Number(opts.drawX) || 0);
    const drawY = Math.round(Number(opts.drawY) || 0);
    const snapX = Math.round(Number(opts.snapX ?? drawX) || 0);
    const snapY = Math.round(Number(opts.snapY ?? drawY) || 0);
    const facing = Number(opts.facing) < 0 ? -1 : 1;
    const isMoving = Boolean(opts.isMoving);
    const worldTime = Number(opts.worldTime) || 0;
    const classId = String(opts.classId || 'knight');

    ctx.save?.();
    ctx.imageSmoothingEnabled = false;

    // 1) hasteTier === 2: 이동 중 짧은 2프레임 반투명 잔상(Afterimage Echo)
    if (hasteTier >= 2 && isMoving && Array.isArray(opts.trailScreenPoints)) {
      const echoTint =
        classId === 'elf'
          ? '#22c55e'
          : classId === 'wizard'
            ? '#3b82f6'
            : '#c9302c';
      for (let i = 0; i < Math.min(2, opts.trailScreenPoints.length); i += 1) {
        const pt = opts.trailScreenPoints[i];
        if (!pt || !Number.isFinite(pt.sx) || !Number.isFinite(pt.sy)) continue;
        const ex = Math.round(pt.sx);
        const ey = Math.round(pt.sy);
        if (Math.hypot(ex - snapX, ey - snapY) < 3) continue;
        ctx.globalAlpha = i === 0 ? 0.28 : 0.16;
        px(ctx, ex - 9, ey - 46, 18, 42, echoTint);
        px(ctx, ex - 6, ey - 52, 12, 8, '#fff7d6');
      }
    }

    // 2) hasteTier >= 1: 이동 시 발밑 바람 파동 티끌 연출
    if (isMoving) {
      for (let d = 0; d < 3; d += 1) {
        const cycle = (worldTime * 8 + d * 0.37) % 1;
        const dx = snapX - facing * Math.round(6 + cycle * 16) + (d - 1) * 4;
        const dy = snapY + 2 - Math.round(cycle * 7) + (d % 2) * 2;
        ctx.globalAlpha = Number(((1 - cycle) * 0.65).toFixed(2));
        px(ctx, dx, dy, 3, 2, d === 0 ? '#fff7d6' : '#22c55e');
      }
    }

    // 3) hasteTier === 2: 무기 끝 클래스별 가속 광채 (근접 진홍 / 엘프 에메랄드 / 마법사 비전 청색)
    if (hasteTier >= 2) {
      const glowOuter =
        classId === 'elf'
          ? '#22c55e'
          : classId === 'wizard'
            ? '#3b82f6'
            : '#c9302c';
      const bob = Math.round(Math.sin(worldTime * 9.5) * 2);
      const wx = drawX + facing * 16;
      const wy = drawY - 32 + bob;
      ctx.globalAlpha = 0.72;
      px(ctx, wx - 3, wy - 1, 7, 3, glowOuter);
      px(ctx, wx - 1, wy - 3, 3, 7, glowOuter);
      ctx.globalAlpha = 0.95;
      px(ctx, wx - 1, wy - 1, 3, 3, '#fff7d6');
    }

    ctx.restore?.();
    return true;
  }

  return {
    init,
    hasCustomActorSprite,
    getActorSprite,
    getPropSprite,
    getDecorPropSprite,
    getCliffSprite,
    getTileSprite,
    getClassPortraitCanvas,
    drawClassPortrait,
    getTacticalFormSprite,
    drawTacticalFormActor,
    drawTacticalFormPortrait,
    drawHasteVisualEffects,
    getContactShadowSprite,
    getIconCanvas,
    drawIconToCanvas,
    drawActorPortrait
  };
})();
