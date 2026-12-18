/* ==========================================================================
   SpriteBank - 외부 이미지 없이 픽셀/도트 감성으로 베이크하는 프로시저럴 스프라이트 엔진
   - 저해상도 오프스크린 캔버스에 도트 단위로 렌더링 후 imageSmoothingEnabled = false 확대
   - 걸음(4프레임), 공격(3프레임), 대기(2프레임), 피격 하얀색 플래시 마스크 자동 생성
   ========================================================================== */

export const SpriteBank = (() => {
  const actorFrames = {}; // key -> { frames: { idle:[], walk:[], attack:[] }, white: {...}, w, h, anchorY }
  const propSprites = {}; // key -> canvas or array of canvases
  const tileSprites = {}; // type_variant -> canvas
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

  // 피격 시 하얀색 플래시 연출용 실루엣 마스크 생성
  function makeWhiteSilhouette(srcCanvas) {
    const { c, ctx } = makeCanvas(srcCanvas.width, srcCanvas.height);
    ctx.drawImage(srcCanvas, 0, 0);
    ctx.globalCompositeOperation = 'source-in';
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.globalCompositeOperation = 'source-over';
    return c;
  }

  // ==========================================================================
  // 1. 아이소메트릭 바닥 타일 텍스처 (64 x 32 다이아몬드 도트 타일)
  // ==========================================================================
  function bakeDiamondTile(baseColors, speckColors, borderDark, variantSeed) {
    const W = 64;
    const H = 32;
    const { c, ctx } = makeCanvas(W, H);
    let seed = variantSeed * 7919 + 12345;
    const rnd = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed / 0x7fffffff;
    };

    // 2px 도트 단위로 다이아몬드 내부 채우기
    for (let y = 0; y < H; y += 2) {
      const dy = Math.abs(y + 1 - H / 2) / (H / 2);
      const halfW = Math.floor((1 - dy) * (W / 2));
      const startX = W / 2 - halfW;
      const endX = W / 2 + halfW;
      for (let x = startX; x < endX; x += 2) {
        const col = baseColors[Math.floor(rnd() * baseColors.length)];
        px(ctx, x, y, 2, 2, col);
        if (rnd() < 0.12 && speckColors.length) {
          px(ctx, x, y, 2, 1, speckColors[Math.floor(rnd() * speckColors.length)]);
        }
      }
    }

    // 타일 경계 음영선 (다크 판타지 특유의 묵직한 석재/토양 타일 결)
    ctx.fillStyle = borderDark;
    for (let i = 0; i < 16; i++) {
      px(ctx, 32 - i * 2, i, 2, 1, borderDark);
      px(ctx, 32 + i * 2 - 2, i, 2, 1, borderDark);
    }

    return c;
  }

  function bakeAllTiles() {
    // 0: 짙은 다크 판타지 잔디
    for (let v = 0; v < 4; v++) {
      tileSprites[`0_${v}`] = bakeDiamondTile(
        ['#182515', '#1b2a17', '#152012', '#1f301a'],
        ['#283d22', '#10180e', '#2f4527'],
        'rgba(8, 14, 7, 0.55)',
        10 + v
      );
    }
    // 1: 거점 광장 회색 돌바닥
    for (let v = 0; v < 3; v++) {
      const tile = bakeDiamondTile(
        ['#34373a', '#2e3134', '#3b3e42', '#292c2f'],
        ['#494d52', '#1f2124', '#2d3829'],
        'rgba(15, 16, 18, 0.72)',
        30 + v
      );
      // 석판 줄눈 디테일 추가
      const ctx = tile.getContext('2d');
      px(ctx, 18, 15, 28, 1, '#202224');
      px(ctx, 30, 8, 1, 16, '#202224');
      tileSprites[`1_${v}`] = tile;
    }
    // 2: 어두운 흙길
    for (let v = 0; v < 3; v++) {
      tileSprites[`2_${v}`] = bakeDiamondTile(
        ['#2c231a', '#261e16', '#33281e', '#221a13'],
        ['#3e3124', '#1a140e'],
        'rgba(14, 10, 7, 0.5)',
        50 + v
      );
    }
    // 3: 보스 고대 제단 석판
    for (let v = 0; v < 2; v++) {
      tileSprites[`3_${v}`] = bakeDiamondTile(
        ['#261c21', '#2d2027', '#1f171b'],
        ['#52232c', '#3d2c35'],
        'rgba(12, 6, 9, 0.75)',
        70 + v
      );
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

    const counts = { idle: 2, walk: 4, attack: 3 };
    Object.keys(counts).forEach((pose) => {
      for (let i = 0; i < counts[pose]; i++) {
        const { c, ctx } = makeCanvas(W, H);
        drawHumanoidPixelFrame(ctx, cfg, pose, i);
        sets[pose].push(c);
        white[pose].push(makeWhiteSilhouette(c));
      }
    });

    actorFrames[id] = { frames: sets, white, w: W, h: H, scale: cfg.scale || 2.05 };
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
        key === 'potion_red' ? ['#dc2626', '#f87171'] :
        key === 'potion_orange' ? ['#ea580c', '#fdba74'] :
        ['#16a34a', '#86efac'];
      px(ctx, 9, 3, 6, 3, '#a16207'); // 코르크 마개
      px(ctx, 8, 6, 8, 2, '#cbd5e1'); // 유리병 목
      px(ctx, 5, 8, 14, 12, '#1e293b');
      px(ctx, 6, 9, 12, 10, col[0]);
      px(ctx, 8, 10, 4, 5, col[1]); // 광택
    } else if (key.startsWith('scroll_')) {
      const seal =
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
    } else if (key.startsWith('helm_')) {
      const col =
        key === 'helm_crown' ? '#facc15' :
        key === 'helm_gold' ? '#eab308' :
        key === 'helm_hood' ? '#581c87' :
        key === 'helm_leather' ? '#166534' : '#94a3b8';
      px(ctx, 5, 6, 14, 13, col);
      px(ctx, 8, 12, 8, 4, '#0f172a');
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
    bakeAllActors();
    bakeEnvironmentProps();
    initialized = true;
  }

  function resolveFallbackActorKey(rawKey) {
    const lower = String(rawKey || '').toLowerCase();
    if (/(archer|bow|ranger|sniper)/.test(lower)) return 'skeleton_archer';
    if (/(wiz|mage|necro|warlock|shaman|imp)/.test(lower)) return 'ash_necromancer';
    if (/(golem|giant|titan|colossus)/.test(lower)) return 'stone_golem';
    if (/(bear|wolf|beast|hound|fang)/.test(lower)) return 'wolf_kin';
    return 'orc_warrior';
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
    return propSprites[propType];
  }

  function getTileSprite(tileCode, x, y) {
    init();
    const variants = tileCode === 0 ? 4 : tileCode === 3 ? 2 : 3;
    const v = Math.abs((x * 31 + y * 17) % variants);
    return tileSprites[`${tileCode}_${v}`] || tileSprites['0_0'];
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

  return {
    init,
    getActorSprite,
    getPropSprite,
    getTileSprite,
    getIconCanvas,
    drawIconToCanvas,
    drawActorPortrait
  };
})();
