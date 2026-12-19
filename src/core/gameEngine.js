/* ==========================================================================
   GameEngine - 2.5D 쿼터뷰(아이소메트릭) 월드 렌더링, Y-깊이정렬, 전투, 강화, 변신, 자동사냥
   ========================================================================== */

import { StorageService } from '../net/storage.js';
import { SessionManager } from '../net/session.js';
import { SocialService } from '../net/social.js';
import { RemotePlayers } from '../game/remotePlayers.js';
import { SoundEngine } from '../audio/soundEngine.js';
import { GameData } from '../data/gameData.js';
import { SpriteBank } from '../render/spriteBank.js';
import { createMonsterState, updateMonsterAI } from '../ai/monsterAI.js';
import {
  MAX_LEVEL,
  isMaxLevel,
  calcExpNeeded,
  calcMeleeDamage,
  rollEnchantStep,
  calcEnchantFee,
  clampAlignment,
  getAlignmentTier,
  canEngagePvp,
  calcMonsterAlignmentRecovery,
  WIZARD_BASIC_SPLASH_HALF_TILES,
  WIZARD_BASIC_PRIMARY_MULT,
  WIZARD_BASIC_SPLASH_MULT,
  WIZARD_BASIC_MAX_TARGETS,
  selectWizardSplashTargets
} from './rules.js';

let RealtimeClient = {
  on: () => () => {},
  connectRoom: async () => ({ ok: false }),
  disconnectRoom: async () => {},
  sendMove: () => false,
  sendFx: () => false,
  sendState: () => false,
  getMetrics: () => ({ status: 'IDLE', txPerSec: 0, rxPerSec: 0, p50Ms: 0, p95Ms: 0 })
};
let PresenceManager = {
  attach: () => {},
  detach: () => {},
  updateState: () => {},
  onChange: () => () => {},
  getOnlineList: () => [],
  getOnlineCount: () => 0
};
const mpModulesReady = Promise.all([
  import('../net/realtime.js'),
  import('../net/presence.js')
])
  .then(([rtMod, prMod]) => {
    RealtimeClient = rtMod.RealtimeClient;
    PresenceManager = prMod.PresenceManager;
  })
  .catch(() => {});

export const GameEngine = (() => {
  const TILE_W = 84;
  const TILE_H = 42;
  const NEWBIE_PROTECT_LEVEL = 10;
  const DEATH_EXP_PENALTY_RATE = 0.05;

  let canvas = null;
  let ctx = null;
  let minimapCanvas = null;
  let minimapCtx = null;

  let running = false;
  let lastTime = 0;
  let worldTime = 0;

  // 세션 정보
  let session = {
    secretCode: '1234',
    nickname: '',
    pin: ''
  };

  // 플레이어 런타임 상태
  let player = null; // 저장 가능한 캐릭터 상태 객체
  let derivedStats = null;

  const actorState = {
    facing: 1, // 1: 우측, -1: 좌측
    pose: 'idle', // 'idle' | 'walk' | 'attack'
    animTimer: 0,
    attackAnimTimer: 0,
    attackCooldown: 0,
    primarySkillCd: 0,
    secondarySkillCd: 0,
    potionCd: 0,
    portalCd: 0,
    moveTarget: null,     // { x, y, showMarker }
    targetMonster: null,  // 현재 공격 타겟 몬스터 참조
    interactTarget: null, // { kind: 'npc'|'portal'|'drop', ref }
    autoHunt: false,
    hitFlashTimer: 0
  };

  // 카메라 & 화면 흔들림(Screen Shake)
  const camera = {
    isoX: 0,
    isoY: 0,
    shakeTime: 0,
    shakeDuration: 0,
    shakeIntensity: 0,
    offsetX: 0,
    offsetY: 0,
    flashColor: null,
    flashAlpha: 0
  };

  // 키보드 WASD / 방향키 상태 및 끼임 감시 워치독 상태
  const keysHeld = {};
  const PLAYER_COLLISION_RADIUS = 0.34;
  const COLLISION_SKIN_EPS = 0.025;
  const STUCK_WATCHDOG_SEC = 0.6;
  const STUCK_MIN_DISP = 0.05;
  const stuckWatchdog = {
    timer: 0,
    anchorX: 0,
    anchorY: 0,
    collisionTicks: 0,
    hadCollisionThisTick: false,
    cooldown: 0,
    initialized: false
  };

  // 현재 맵 내 동적 객체들 및 맵별 바닥 드롭 영속 보관소(B5 해소)
  const groundDropsByMap = new Map();
  let monsters = [];
  let respawnQueue = [];
  let projectiles = [];
  let groundDrops = [];
  let floatingTexts = [];
  let particles = [];
  let groundEffects = []; // 이동 초록 마커, 유성 폭발 원, 스턴 충격파 등
  let forestBossKillGauge = 0;
  let autoSaveTimer = 0;

  // 멀티플레이어 실시간 동기화 및 FPS 계측 상태
  let netUnsubs = [];
  let presenceHeartbeatTimer = null;
  let socialPollTimer = null;
  let socialSyncInFlight = false;
  let socialMutationLockCount = 0;
  let lastTrackedActiveTradeId = null;
  let activeCharacterId = '';
  let mpConnectSeq = 0;
  let lastSnapshotX = NaN;
  let lastSnapshotY = NaN;
  let lastSnapshotMap = '';
  const frameTimestamps = [];
  let currentFps = 60;

  // Stage 4: 소셜(파티·1:1 거래·우편·결의단/공용창고) 및 성향치(0~1000)·PvP 상태 캐시
  let socialState = {
    loaded: false,
    mutationInFlight: false,
    alignmentScore: 500,
    alignmentTier: 'neutral',
    pkCount: 0,
    lawfulKills: 0,
    party: null,
    partyMembers: [],
    partyInvites: [],
    trade: null,
    tradeInitiatorItems: [],
    tradePartnerItems: [],
    unreadMailCount: 0,
    unclaimedMailCount: 0,
    guild: null,
    guildMyRole: null,
    guildMembers: [],
    guildWarehouseSummary: null,
    publicGuilds: [],
    lastSyncedAt: 0
  };

  // Stage 3: 전설 드롭 계정당 1일 1회(UTC) 서버 권위 쿨다운 캐시 및 in-flight 가드
  let legendaryClaimInFlight = false;
  let legendaryCooldownState = {
    loaded: false,
    can_claim: true,
    canClaim: true,
    claimed_today: false,
    claimedToday: false,
    last_item_id: null,
    last_claimed_at: null,
    next_reset_at: null,
    remaining_seconds: 0,
    syncedAtMs: 0
  };

  function formatCooldownHms(totalSec) {
    const s = Math.max(0, Math.floor(Number(totalSec) || 0));
    const hh = String(Math.floor(s / 3600)).padStart(2, '0');
    const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
    const ss = String(s % 60).padStart(2, '0');
    return `${hh}:${mm}:${ss}`;
  }

  function getLiveLegendaryCooldown() {
    const nowMs = Date.now();
    if (legendaryCooldownState.can_claim) {
      return {
        ...legendaryCooldownState,
        inFlight: legendaryClaimInFlight,
        can_claim: true,
        canClaim: true,
        claimed_today: false,
        claimedToday: false,
        remaining_seconds: 0,
        remainingSeconds: 0
      };
    }

    let remSec = 0;
    if (legendaryCooldownState.next_reset_at) {
      const resetMs = new Date(legendaryCooldownState.next_reset_at).getTime();
      if (Number.isFinite(resetMs)) {
        remSec = Math.max(0, Math.ceil((resetMs - nowMs) / 1000));
      }
    } else if (legendaryCooldownState.syncedAtMs > 0) {
      const elapsedSec = Math.floor((nowMs - legendaryCooldownState.syncedAtMs) / 1000);
      remSec = Math.max(0, (legendaryCooldownState.remaining_seconds || 0) - elapsedSec);
    }

    if (remSec <= 0) {
      legendaryCooldownState = {
        ...legendaryCooldownState,
        can_claim: true,
        canClaim: true,
        claimed_today: false,
        claimedToday: false,
        remaining_seconds: 0,
        syncedAtMs: nowMs
      };
      return {
        ...legendaryCooldownState,
        inFlight: legendaryClaimInFlight,
        remainingSeconds: 0
      };
    }

    return {
      ...legendaryCooldownState,
      inFlight: legendaryClaimInFlight,
      can_claim: false,
      canClaim: false,
      claimed_today: true,
      claimedToday: true,
      remaining_seconds: remSec,
      remainingSeconds: remSec
    };
  }

  function emitLegendaryCooldownEvent() {
    if (typeof window !== 'undefined' && typeof CustomEvent !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('valtra-legendary-cooldown', {
          detail: getLiveLegendaryCooldown()
        })
      );
    }
  }

  async function refreshLegendaryCooldown() {
    try {
      const res = await StorageService.getLegendaryCooldown();
      if (res && res.ok) {
        const claimed = Boolean(res.claimed_today);
        const canClaim = res.can_claim !== undefined ? Boolean(res.can_claim) : !claimed;
        legendaryCooldownState = {
          loaded: true,
          can_claim: canClaim,
          canClaim,
          claimed_today: claimed,
          claimedToday: claimed,
          last_item_id: res.last_item_id || null,
          last_claimed_at: res.last_claimed_at || null,
          next_reset_at: res.next_reset_at || null,
          remaining_seconds: canClaim ? 0 : Math.max(1, Number(res.remaining_seconds || 0)),
          syncedAtMs: Date.now()
        };
      }
    } catch (_) {}
    emitLegendaryCooldownEvent();
    callbacks.onHudUpdate();
    return getLiveLegendaryCooldown();
  }

  async function tryClaimLegendaryDrop(itemOrId, monsterId = null) {
    if (!player) return { ok: false, allowed: false, reason: 'NO_PLAYER' };
    const eTpl =
      typeof itemOrId === 'string'
        ? GameData.EQUIP_TEMPLATES[itemOrId]
        : itemOrId;
    if (!eTpl) return { ok: false, allowed: false, reason: 'UNKNOWN_ITEM' };

    const itemId = eTpl.templateId || eTpl.id;
    if (legendaryClaimInFlight) {
      return { ok: false, allowed: false, reason: 'IN_FLIGHT' };
    }

    legendaryClaimInFlight = true;
    emitLegendaryCooldownEvent();

    try {
      const res = await StorageService.claimLegendaryDrop({
        itemId,
        monsterId
      });

      if (res && res.allowed === true) {
        legendaryCooldownState = {
          loaded: true,
          can_claim: false,
          canClaim: false,
          claimed_today: true,
          claimedToday: true,
          last_item_id: itemId,
          last_claimed_at: res.claimed_at || new Date().toISOString(),
          next_reset_at: res.next_reset_at || null,
          remaining_seconds: Math.max(1, Number(res.remaining_seconds || 1)),
          syncedAtMs: Date.now()
        };

        const newEquip = {
          uid: `eq_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          templateId: itemId,
          itemId,
          name: eTpl.name,
          slot: eTpl.slot,
          equipCategory: eTpl.equipCategory,
          iconType: eTpl.iconType,
          rarity: eTpl.rarity || 'legend',
          grade: eTpl.grade || 'legendary',
          enchant: 0
        };
        player.bagEquips.push(newEquip);

        SoundEngine.playItemDrop(true);
        triggerScreenFlash('rgba(255, 215, 70, 1)', 0.28);
        spawnBurstParticles(player.x, player.y, '#fde047', 28);

        const notice = `★ [전설 획득] ${player.nickname}님이 전설 장비 [${eTpl.name}]을(를) 획득했습니다! ★`;
        log(notice, 'legend');
        StorageService.pushGlobalNotice(session.secretCode, notice, 'gold');

        emitLegendaryCooldownEvent();
        callbacks.onInventoryChanged();
        callbacks.onHudUpdate();
        await saveCurrentCharacter(true);
        return res;
      }

      // 당일 일일 한도 도달(DAILY_CAP_REACHED) 또는 미승인: 지급 차단
      if (res?.reason === 'DAILY_CAP_REACHED' || res?.claimed_today) {
        legendaryCooldownState = {
          loaded: true,
          can_claim: false,
          canClaim: false,
          claimed_today: true,
          claimedToday: true,
          last_item_id: res.last_item_id || legendaryCooldownState.last_item_id,
          last_claimed_at: res.last_claimed_at || legendaryCooldownState.last_claimed_at,
          next_reset_at: res.next_reset_at || legendaryCooldownState.next_reset_at,
          remaining_seconds: Math.max(
            1,
            Number(res.remaining_seconds || legendaryCooldownState.remaining_seconds || 1)
          ),
          syncedAtMs: Date.now()
        };
        const liveCd = getLiveLegendaryCooldown();
        const remainHms = formatCooldownHms(liveCd.remaining_seconds);
        log(
          `⛔ [전설 드롭 쿨다운] 계정 전설 획득 쿨다운 적용 중으로 [${eTpl.name}] 획득이 제한되었습니다. (초기화까지 ${remainHms})`,
          'warn'
        );
      } else {
        log(`⚠ 전설 전리품 [${eTpl.name}] 서버 귀속 확인에 실패하여 지급이 보류되었습니다.`, 'warn');
      }

      emitLegendaryCooldownEvent();
      callbacks.onHudUpdate();
      return res;
    } finally {
      legendaryClaimInFlight = false;
      emitLegendaryCooldownEvent();
    }
  }

  // UI 콜백 훅
  let callbacks = {
    onLog: () => {},
    onHudUpdate: () => {},
    onOpenModal: () => {},
    onInventoryChanged: () => {}
  };

  function setCallbacks(cb) {
    callbacks = { ...callbacks, ...cb };
  }

  function log(msg, category = 'info') {
    callbacks.onLog(msg, category);
  }

  // ==========================================================================
  // 좌표 변환 (2.5D 아이소메트릭 월드 <-> 스크린)
  // ==========================================================================
  function worldToIso(wx, wy) {
    return {
      ix: (wx - wy) * (TILE_W * 0.5),
      iy: (wx + wy) * (TILE_H * 0.5)
    };
  }

  function worldToScreen(wx, wy) {
    const { ix, iy } = worldToIso(wx, wy);
    return {
      sx: canvas.width * 0.5 + (ix - camera.isoX) + camera.offsetX,
      sy: canvas.height * 0.5 + (iy - camera.isoY) + camera.offsetY,
      iy
    };
  }

  function screenToWorld(sx, sy) {
    const relX = sx - canvas.width * 0.5 + camera.isoX;
    const relY = sy - canvas.height * 0.5 + camera.isoY;
    const halfW = TILE_W * 0.5;
    const halfH = TILE_H * 0.5;
    const wx = (relY / halfH + relX / halfW) * 0.5;
    const wy = (relY / halfH - relX / halfW) * 0.5;
    return { wx, wy };
  }

  function triggerShake(intensity = 6, duration = 0.18) {
    camera.shakeIntensity = Math.max(camera.shakeIntensity, intensity);
    camera.shakeDuration = Math.max(camera.shakeDuration, duration);
    camera.shakeTime = camera.shakeDuration;
  }

  function triggerScreenFlash(color = 'rgba(255, 215, 90, 1)', alpha = 0.32) {
    camera.flashColor = color;
    camera.flashAlpha = alpha;
  }

  // ==========================================================================
  // 캐릭터 파생 능력치 계산 (레벨 + 장비 + 인챈트 보너스 + 변신 + 가속 물약)
  // ==========================================================================
  function recalcStats() {
    if (!player) return null;
    const cls = GameData.CLASSES[player.classId] || GameData.CLASSES.knight;
    const lv = player.level;

    let maxHp = Math.floor(cls.baseHp + (lv - 1) * cls.hpPerLv);
    let maxMp = Math.floor(cls.baseMp + (lv - 1) * cls.mpPerLv);
    let atk = Math.floor(cls.baseAtk + (lv - 1) * cls.atkPerLv);
    let def = Math.floor(cls.baseDef + (lv - 1) * cls.defPerLv);
    let crit = cls.critChance;
    let weaponEnchant = 0;

    Object.values(player.equipment).forEach((inst) => {
      if (!inst) return;
      const tpl = GameData.EQUIP_TEMPLATES[inst.templateId];
      if (!tpl) return;
      const bonus = GameData.ENCHANT_RULES.getBonusStats(inst);
      atk += (tpl.atk || 0) + bonus.atk;
      def += (tpl.def || 0) + bonus.def;
      maxHp += (tpl.bonusHp || 0) + bonus.hp;
      maxMp += tpl.bonusMp || 0;
      crit += tpl.critBonus || 0;
      if (inst.slot === 'weapon') {
        weaponEnchant = inst.enchant || 0;
      }
    });

    let atkSpeedMult = 1.0;
    let moveSpeedMult = 1.0;

    // 속도 향상 물약(헤이스트) 효과
    if (player.buffs?.hasteRemainSec > 0) {
      atkSpeedMult *= 1.20;
      moveSpeedMult *= 1.15;
    }

    // 변신 시스템 효과 (최대 공속 1.6배, 이속 1.25배)
    let activePoly = null;
    if (player.polymorph?.activeId && player.polymorph.remainSec > 0) {
      activePoly = GameData.POLYMORPHS.find((p) => p.id === player.polymorph.activeId) || null;
      if (activePoly) {
        atkSpeedMult *= activePoly.atkSpeedMult;
        moveSpeedMult *= activePoly.moveSpeedMult;
        atk += activePoly.bonusAtk || 0;
      }
    }

    player.hp = Math.min(player.hp, maxHp);
    player.mp = Math.min(player.mp, maxMp);

    derivedStats = {
      maxHp,
      maxMp,
      atk,
      def,
      crit: Math.min(0.78, crit),
      hitRate: cls.hitRate,
      doubleHitChance: cls.doubleHitChance || 0,
      attackRange: cls.attackRange,
      attackInterval: Math.max(0.24, cls.attackInterval / atkSpeedMult),
      moveSpeed: cls.moveSpeed * moveSpeedMult,
      atkSpeedMult,
      moveSpeedMult,
      weaponEnchant,
      activePoly
    };

    return derivedStats;
  }

  // ==========================================================================
  // 게임 시작 / 맵 전환 / 몬스터 스폰
  // ==========================================================================
  function initCanvas() {
    canvas = document.getElementById('gameCanvas');
    ctx = canvas.getContext('2d');
    minimapCanvas = document.getElementById('minimapCanvas');
    minimapCtx = minimapCanvas.getContext('2d');

    const resize = () => {
      canvas.width = window.innerWidth;
      canvas.height = window.innerHeight;
      ctx.imageSmoothingEnabled = false;
    };
    window.addEventListener('resize', resize);
    resize();

    bindInputEvents();
  }

  function normalizeMapId(mapId) {
    if (mapId === 'village') return 'whisper_isle';
    if (mapId === 'forest') return 'ash_forest';
    return mapId || 'whisper_isle';
  }

  function getMapDrops(mapId) {
    const normId = normalizeMapId(mapId);
    if (!groundDropsByMap.has(normId)) {
      groundDropsByMap.set(normId, []);
    }
    return groundDropsByMap.get(normId);
  }

  function getGroundDropCount(mapId = player?.mapId) {
    if (!mapId) return 0;
    const normId = normalizeMapId(mapId);
    const list = groundDropsByMap.get(normId);
    return Array.isArray(list) ? list.length : 0;
  }

  function isPointInSafePad(map, wx, wy) {
    if (!map) return false;
    if (map.isSafeZone || map.safe) return true;
    if (
      Number.isFinite(map.spawnX) &&
      Number.isFinite(map.spawnY) &&
      Math.hypot(wx - map.spawnX, wy - map.spawnY) < 3.5
    ) {
      return true;
    }
    if (Array.isArray(map.portals)) {
      for (let i = 0; i < map.portals.length; i++) {
        const pt = map.portals[i];
        if (Math.hypot(wx - pt.x, wy - pt.y) < 3.5) {
          return true;
        }
      }
    }
    return false;
  }

  function buildPresenceProfile() {
    if (!player) return null;
    const polyActive =
      player.polymorph?.activeId && player.polymorph.remainSec > 0
        ? player.polymorph.activeId
        : null;
    return {
      name: player.nickname,
      classId: player.classId,
      polyId: polyActive,
      level: player.level,
      map: player.mapId,
      x: Number(player.x.toFixed(2)),
      y: Number(player.y.toFixed(2)),
      dir: actorState.facing,
      anim: actorState.pose
    };
  }

  async function disconnectMultiplayer() {
    mpConnectSeq += 1;
    if (presenceHeartbeatTimer) {
      clearInterval(presenceHeartbeatTimer);
      presenceHeartbeatTimer = null;
    }
    if (socialPollTimer) {
      clearInterval(socialPollTimer);
      socialPollTimer = null;
    }
    for (const off of netUnsubs) {
      try {
        off();
      } catch (_) {}
    }
    netUnsubs = [];
    activeCharacterId = '';
    await mpModulesReady;
    PresenceManager.detach();
    RemotePlayers.clear();
    await RealtimeClient.disconnectRoom();
  }

  async function connectMultiplayer() {
    const seq = ++mpConnectSeq;
    if (presenceHeartbeatTimer) {
      clearInterval(presenceHeartbeatTimer);
      presenceHeartbeatTimer = null;
    }
    for (const off of netUnsubs) {
      try {
        off();
      } catch (_) {}
    }
    netUnsubs = [];
    await mpModulesReady;
    if (seq !== mpConnectSeq) return;
    PresenceManager.detach();
    RemotePlayers.clear();

    if (!player) return;

    const characterId = String(
      player.id ||
        SessionManager.getSession()?.characterId ||
        StorageService.getSession()?.characterId ||
        `${session.secretCode}:${session.nickname}`
    );
    activeCharacterId = characterId;

    SessionManager.bindUnloadFlush(() =>
      player ? { player, roomCode: session.secretCode, session } : null
    );
    SessionManager.recordPositionSnapshot(player, session.secretCode);
    lastSnapshotX = player.x;
    lastSnapshotY = player.y;
    lastSnapshotMap = player.mapId;

    netUnsubs.push(
      RealtimeClient.on('move', (pkt) => {
        RemotePlayers.onMovePacket(pkt, characterId);
      }),
      RealtimeClient.on('fx', (pkt) => {
        if (
          player &&
          pkt &&
          String(pkt.id || '') !== characterId &&
          normalizeMapId(pkt.map) === player.mapId &&
          Number.isFinite(Number(pkt.x)) &&
          Number.isFinite(Number(pkt.y))
        ) {
          spawnBurstParticles(Number(pkt.x), Number(pkt.y), pkt.color || '#fde047', 12);
        }
      }),
      PresenceManager.onChange((list) => {
        RemotePlayers.syncFromPresence(list, characterId);
        callbacks.onHudUpdate();
        emitSocialStateEvent();
      }),
      RealtimeClient.on('state', (pkt) => {
        if (!player || !pkt || typeof pkt !== 'object' || String(pkt.fromId || pkt.attackerId || '') === characterId) return;
        if (pkt.type === 'social_sync') {
          if (!pkt.targetId || String(pkt.targetId) === characterId || ['party_exp', 'party', 'guild', 'trade'].includes(pkt.domain)) {
            (pkt.reloadChar ? reloadAuthoritativeCharacter({ preserveLocalPosition: true }) : Promise.resolve())
              .then(() => refreshSocialState({ silent: true }))
              .catch(() => {});
          }
        } else if (pkt.type === 'pvp_sync' && String(pkt.targetId || '') === characterId) {
          const dead = Boolean(pkt.killed);
          const who = String(pkt.attackerName || '상대 모험가');
          const dmg = Math.max(1, Math.floor(Number(pkt.damage || 1)));
          reloadAuthoritativeCharacter({ preserveLocalPosition: !dead })
            .then(() => {
              if (dead) {
                const msg = `💀 [PvP 피격 후송] ${who}의 공격(${dmg} 피해)으로 [속삭임 섬]에 후송되었습니다.`;
                log(msg, 'warn');
                if (typeof window !== 'undefined' && typeof CustomEvent !== 'undefined') {
                  window.dispatchEvent(new CustomEvent('valtra-player-death', { detail: { level: player?.level || 1, newbieProtected: false, lostExp: Number(pkt.expLost || 0), remainExp: player?.exp || 0, message: msg } }));
                }
              } else {
                actorState.hitFlashTimer = 0.12;
                addFloatingText(player.x, player.y, `-${dmg}`, 'player_hit');
                log(`⚔ [PvP 피격] ${who}에게 ${dmg} 피해!`, 'warn');
              }
              return refreshSocialState({ silent: true });
            })
            .catch(() => {});
        }
      })
    );

    const initialProfile = buildPresenceProfile();
    const connRes = await RealtimeClient.connectRoom({
      roomCode: session.secretCode,
      characterId,
      profile: initialProfile
    });

    if (seq !== mpConnectSeq || !player) return;

    if (connRes?.ok) {
      PresenceManager.attach({
        roomCode: session.secretCode,
        characterId,
        initialProfile: buildPresenceProfile() || initialProfile
      });
      RemotePlayers.syncFromPresence(PresenceManager.getOnlineList(), characterId);
      callbacks.onHudUpdate();

      presenceHeartbeatTimer = setInterval(() => {
        if (player) {
          PresenceManager.updateState(buildPresenceProfile());
        }
      }, 15000);
    }
  }

  function startSession(secretCode, nickname, pin, characterData) {
    SpriteBank.init();
    if (!canvas) initCanvas();

    session = { secretCode, nickname, pin };
    player = characterData;

    // 누락 필드 및 레벨(1..40)·화폐·성향·맵 키 정규화
    player.level = Math.max(1, Math.min(MAX_LEVEL, Math.floor(Number(player.level) || 1)));
    player.exp = isMaxLevel(player.level)
      ? 0
      : Math.max(0, Math.floor(Number(player.exp) || 0));
    player.expPct = isMaxLevel(player.level)
      ? 100
      : Number(
          Math.min(100, (player.exp / Math.max(1, calcExpNeeded(player.level))) * 100).toFixed(2)
        );
    if (!player.warehouse) player.warehouse = { cur: 0, gold: 0, equips: [] };
    player.cur = Math.max(0, Math.floor(player.cur ?? player.gold ?? 0));
    player.gold = player.cur;
    player.warehouse.cur = Math.max(0, Math.floor(player.warehouse.cur ?? player.warehouse.gold ?? 0));
    player.warehouse.gold = player.warehouse.cur;
    player.alignment = Math.max(0, Math.min(1000, Math.round(player.alignment ?? 500)));
    player.mapId = normalizeMapId(player.mapId);

    if (!player.autoSettings) {
      player.autoSettings = { autoPotionPct: 70, autoReturnPct: 25, autoUseSkill: true, autoLoot: true };
    }
    if (!player.polymorph) player.polymorph = { activeId: null, remainSec: 0 };
    if (!player.buffs) player.buffs = { hasteRemainSec: 0 };
    if (!player.stats) player.stats = { kills: 0, bossKills: 0, maxEnchantReached: 0 };

    groundDropsByMap.clear();
    recalcStats();
    enterMap(player.mapId, player.x, player.y, true);

    const { ix, iy } = worldToIso(player.x, player.y);
    camera.isoX = ix;
    camera.isoY = iy;

    if (!running) {
      running = true;
      lastTime = performance.now();
      requestAnimationFrame(gameLoop);
    }

    log(`[발트라 대륙] ${player.nickname}(${player.className}, Lv.${player.level})님 환영합니다!`, 'enchant-ok');
    log(`조작: 바닥/몬스터 클릭 또는 WASD 이동 | 우하단 [AUTO] 자동사냥`, 'info');
    legendaryClaimInFlight = false;
    socialMutationLockCount = 0;
    lastTrackedActiveTradeId = null;
    socialState = {
      ...socialState,
      loaded: false,
      mutationInFlight: false,
      alignmentScore: clampAlignment(player.alignment ?? 500),
      alignmentTier: getAlignmentTier(player.alignment ?? 500)
    };
    refreshLegendaryCooldown().catch(() => {});
    refreshSocialState({ silent: true }).catch(() => {});
    if (socialPollTimer) clearInterval(socialPollTimer);
    socialPollTimer = setInterval(() => {
      if (player && running) {
        refreshSocialState({ silent: true }).catch(() => {});
      }
    }, 10000);
    callbacks.onHudUpdate();
    connectMultiplayer().catch(() => {});
  }

  function enterMap(mapId, spawnX, spawnY, silent = false) {
    const normId = normalizeMapId(mapId);
    const map = GameData.MAPS[normId] || GameData.MAPS.whisper_isle;
    player.mapId = map.id;
    player.x = Number.isFinite(Number(spawnX)) ? Number(spawnX) : map.spawnX;
    player.y = Number.isFinite(Number(spawnY)) ? Number(spawnY) : map.spawnY;

    actorState.moveTarget = null;
    actorState.targetMonster = null;
    actorState.interactTarget = null;
    actorState.portalCd = 1.2;
    resetMovementInputs({ clearTargets: true });
    ensurePlayerUnstuck(map);
    stuckWatchdog.anchorX = player.x;
    stuckWatchdog.anchorY = player.y;
    stuckWatchdog.initialized = true;
    projectiles = [];
    groundDrops = getMapDrops(map.id);
    monsters = [];
    respawnQueue = [];
    groundEffects = [];

    if (!map.isSafeZone) {
      forestBossKillGauge = 0;
      initForestMonsters(map);
      if (!silent) {
        const bossTpl =
          GameData.MONSTERS[map.bossMonsterId || 'ember_tomb_lord'] ||
          GameData.MONSTERS.ember_tomb_lord;
        log(
          `[${map.name}] 전투 지역에 진입했습니다. 몬스터 처치 시 보스 '${bossTpl?.name || '잿불왕 무덤군주'}'가 출현합니다!`,
          'warn'
        );
      }
    } else {
      if (!silent) {
        log(`[${map.name}] 안전지대에 도착했습니다. 체력과 마나가 빠르게 회복됩니다.`, 'exp');
      }
    }

    const { ix, iy } = worldToIso(player.x, player.y);
    camera.isoX = ix;
    camera.isoY = iy;

    spawnBurstParticles(player.x, player.y, '#60a5fa', 18);
    SessionManager.recordPositionSnapshot(player, session.secretCode);
    lastSnapshotX = player.x;
    lastSnapshotY = player.y;
    lastSnapshotMap = player.mapId;
    if (activeCharacterId) {
      PresenceManager.updateState(buildPresenceProfile());
    }
    callbacks.onHudUpdate();
  }

  function initForestMonsters(map) {
    let uid = 1;
    (map.spawnZones || []).forEach((zone) => {
      for (let i = 0; i < zone.count; i++) {
        spawnMonsterInZone(zone, `mob_${map.id}_${uid++}`, map);
      }
    });
  }

  function findWalkablePointNear(map, cx, cy, spread) {
    const maxW = map.width || map.size;
    const maxH = map.height || map.size;
    for (let attempt = 0; attempt < 18; attempt++) {
      const ang = Math.random() * Math.PI * 2;
      const dist = Math.random() * spread;
      const wx = Math.max(2.5, Math.min(maxW - 2.5, cx + Math.cos(ang) * dist));
      const wy = Math.max(2.5, Math.min(maxH - 2.5, cy + Math.sin(ang) * dist));
      if (!map.isSafeZone && isPointInSafePad(map, wx, wy)) continue;
      if (!isBlockedByProp(map, wx, wy, 0.45)) {
        return { x: wx, y: wy };
      }
    }
    return { x: cx, y: cy };
  }

  function spawnMonsterInZone(zone, uid, targetMap = null) {
    const map = targetMap || GameData.MAPS[player?.mapId] || GameData.MAPS.ash_forest;
    const tpl = GameData.MONSTERS[zone.monsterId];
    if (!tpl || !map) return null;
    const pos = findWalkablePointNear(map, zone.cx, zone.cy, zone.spread);

    const mob = createMonsterState(
      tpl,
      { x: pos.x, y: pos.y, homeX: zone.cx, homeY: zone.cy },
      uid,
      {
        zoneRef: zone,
        facing: Math.random() < 0.5 ? -1 : 1,
        animTimer: Math.random() * 2,
        attackCd: 0.35 + Math.random() * 0.45,
        idleTimer: 1.0 + Math.random() * 2.2
      }
    );
    monsters.push(mob);
    return mob;
  }

  function spawnFieldBoss() {
    const map = GameData.MAPS[player?.mapId];
    if (!map || map.isSafeZone) return;
    if (monsters.some((m) => m.tpl.isBoss)) return;

    const bossId = map.bossMonsterId || 'ember_tomb_lord';
    const tpl = GameData.MONSTERS[bossId] || GameData.MONSTERS.ember_tomb_lord;
    if (!tpl) return;

    const maxW = map.width || map.size;
    const maxH = map.height || map.size;
    const altarX = Number(map.bossSpawnX ?? maxW * 0.72);
    const altarY = Number(map.bossSpawnY ?? maxH * 0.72);
    const distToAltar = Math.hypot(player.x - altarX, player.y - altarY);
    let bx = altarX;
    let by = altarY;
    if (distToAltar > 16) {
      const pos = findWalkablePointNear(
        map,
        Math.min(maxW - 4, player.x + 5.5),
        Math.min(maxH - 4, player.y + 5.5),
        3.0
      );
      bx = pos.x;
      by = pos.y;
    }

    const boss = createMonsterState(
      tpl,
      { x: bx, y: by, homeX: bx, homeY: by },
      `boss_${Date.now()}`,
      {
        facing: -1,
        attackCd: 0.5,
        idleTimer: 1.5
      }
    );

    monsters.push(boss);
    SoundEngine.playBossSpawn();
    triggerShake(11, 0.45);
    triggerScreenFlash('rgba(220, 38, 38, 1)', 0.35);
    spawnBurstParticles(bx, by, '#ef4444', 36);
    groundEffects.push({ type: 'meteor_ring', x: bx, y: by, radius: 3.2, life: 0.8, maxLife: 0.8, color: '#ef4444' });

    const msg = `☠ [필드 보스 출현] ${map.name}에 '${tpl.name}'가 강림했습니다! 미니맵의 노란 해골 표식을 확인하세요!`;
    log(msg, 'warn');
    StorageService.pushGlobalNotice(session.secretCode, msg, 'red');
  }

  function findPropOverlap(map, wx, wy, actorRadius = PLAYER_COLLISION_RADIUS) {
    const maxW = map.width || map.size;
    const maxH = map.height || map.size;
    const minB = 1.5;
    const maxBX = maxW - 1.5;
    const maxBY = maxH - 1.5;
    let deepest = null;

    if (wx < minB) {
      deepest = { type: 'bound', pushX: minB - wx, pushY: 0, depth: minB - wx, nx: 1, ny: 0 };
    } else if (wx > maxBX) {
      deepest = { type: 'bound', pushX: maxBX - wx, pushY: 0, depth: wx - maxBX, nx: -1, ny: 0 };
    }
    if (wy < minB) {
      const d = minB - wy;
      if (!deepest || d > deepest.depth) deepest = { type: 'bound', pushX: 0, pushY: d, depth: d, nx: 0, ny: 1 };
    } else if (wy > maxBY) {
      const d = wy - maxBY;
      if (!deepest || d > deepest.depth) deepest = { type: 'bound', pushX: 0, pushY: -d, depth: d, nx: 0, ny: -1 };
    }

    const props = map.props || [];
    for (let i = 0; i < props.length; i++) {
      const p = props[i];
      const r = (p.radius || 0.45) + actorRadius * 0.65;
      const dx = wx - p.x;
      const dy = wy - p.y;
      const dist = Math.hypot(dx, dy);
      if (dist < r) {
        const depth = r - dist;
        const nx = dist > 1e-4 ? dx / dist : 1;
        const ny = dist > 1e-4 ? dy / dist : 0;
        if (!deepest || depth > deepest.depth) {
          deepest = { type: 'prop', prop: p, pushX: nx * depth, pushY: ny * depth, depth, nx, ny };
        }
      }
    }
    return deepest;
  }

  function isBlockedByProp(map, wx, wy, actorRadius = 0.4) {
    return findPropOverlap(map, wx, wy, actorRadius) !== null;
  }

  function ensurePlayerUnstuck(targetMap = null) {
    if (!player) return { unstuck: false, moved: false };
    const map = targetMap || GameData.MAPS[player.mapId];
    if (!map) return { unstuck: false, moved: false };
    const maxW = map.width || map.size;
    const maxH = map.height || map.size;
    const clampX = (v) => Math.max(1.55, Math.min(maxW - 1.55, v));
    const clampY = (v) => Math.max(1.55, Math.min(maxH - 1.55, v));

    if (!Number.isFinite(player.x) || !Number.isFinite(player.y)) {
      player.x = map.spawnX;
      player.y = map.spawnY;
    }

    const triggerRadius = Math.max(0.24, PLAYER_COLLISION_RADIUS - COLLISION_SKIN_EPS);
    const initialOverlap = findPropOverlap(map, player.x, player.y, triggerRadius);
    if (!initialOverlap) {
      return { unstuck: false, moved: false, x: player.x, y: player.y };
    }

    // 1단계: 최소 침투 벡터(MTV) 반복 밀어내기 (최대 6회)
    let cx = clampX(player.x);
    let cy = clampY(player.y);
    for (let iter = 0; iter < 6; iter++) {
      let sumX = 0;
      let sumY = 0;
      let hit = false;
      const props = map.props || [];
      for (let i = 0; i < props.length; i++) {
        const p = props[i];
        const r = (p.radius || 0.45) + PLAYER_COLLISION_RADIUS * 0.65 + COLLISION_SKIN_EPS;
        const dx = cx - p.x;
        const dy = cy - p.y;
        const dist = Math.hypot(dx, dy);
        if (dist < r) {
          hit = true;
          const nx = dist > 1e-4 ? dx / dist : Math.cos(iter * 1.1);
          const ny = dist > 1e-4 ? dy / dist : Math.sin(iter * 1.1);
          const push = r - dist + 0.015;
          sumX += nx * push;
          sumY += ny * push;
        }
      }
      if (!hit) break;
      cx = clampX(cx + sumX);
      cy = clampY(cy + sumY);
      if (!isBlockedByProp(map, cx, cy, PLAYER_COLLISION_RADIUS)) {
        player.x = cx;
        player.y = cy;
        return { unstuck: true, moved: true, method: 'mtv', x: cx, y: cy };
      }
    }

    // 2단계: 나선형/동심원 반경 탐색으로 가장 가까운 유효 이동 가능 좌표에 스냅
    const origX = clampX(player.x);
    const origY = clampY(player.y);
    for (let radius = 0.25; radius <= 8.0; radius += 0.25) {
      const samples = radius < 2.0 ? 16 : 24;
      let best = null;
      let bestDist = Infinity;
      for (let s = 0; s < samples; s++) {
        const ang = (s / samples) * Math.PI * 2;
        const tx = clampX(origX + Math.cos(ang) * radius);
        const ty = clampY(origY + Math.sin(ang) * radius);
        if (!isBlockedByProp(map, tx, ty, PLAYER_COLLISION_RADIUS + COLLISION_SKIN_EPS)) {
          const d = Math.hypot(tx - origX, ty - origY);
          if (d < bestDist) {
            bestDist = d;
            best = { x: tx, y: ty };
          }
        }
      }
      if (best) {
        player.x = best.x;
        player.y = best.y;
        return { unstuck: true, moved: true, method: 'spiral', x: best.x, y: best.y };
      }
    }

    // 3단계: 최후 안전 스폰 좌표 복구
    const safePt = findWalkablePointNear(map, map.spawnX, map.spawnY, 3.0);
    player.x = safePt.x;
    player.y = safePt.y;
    return { unstuck: true, moved: true, method: 'spawn_fallback', x: player.x, y: player.y };
  }

  function nudgePlayerFromStuck(map, dirX = 0, dirY = 0) {
    if (!player || !map) return false;
    const escaped = ensurePlayerUnstuck(map);
    if (escaped.moved) return true;

    // 클릭 이동 타겟 자체가 구조물 내부이고 이미 벽면에 인접해 있으면 타겟 해제
    if (
      actorState.moveTarget &&
      isBlockedByProp(map, actorState.moveTarget.x, actorState.moveTarget.y, PLAYER_COLLISION_RADIUS) &&
      Math.hypot(actorState.moveTarget.x - player.x, actorState.moveTarget.y - player.y) <= 2.4
    ) {
      actorState.moveTarget = null;
      return false;
    }

    const maxW = map.width || map.size;
    const maxH = map.height || map.size;
    const clampX = (v) => Math.max(1.55, Math.min(maxW - 1.55, v));
    const clampY = (v) => Math.max(1.55, Math.min(maxH - 1.55, v));
    const dLen = Math.hypot(dirX, dirY);
    const ux = dLen > 1e-4 ? dirX / dLen : 0;
    const uy = dLen > 1e-4 ? dirY / dLen : 0;

    let best = null;
    let bestScore = -Infinity;
    for (let radius = 0.42; radius <= 2.2; radius += 0.32) {
      for (let s = 0; s < 16; s++) {
        const ang = (s / 16) * Math.PI * 2;
        const tx = clampX(player.x + Math.cos(ang) * radius);
        const ty = clampY(player.y + Math.sin(ang) * radius);
        if (Math.hypot(tx - player.x, ty - player.y) < 0.25) continue;
        if (!isBlockedByProp(map, tx, ty, PLAYER_COLLISION_RADIUS + COLLISION_SKIN_EPS)) {
          const align = dLen > 1e-4 ? Math.cos(ang) * ux + Math.sin(ang) * uy : 0;
          const score = align * 1.4 - radius * 0.45;
          if (score > bestScore) {
            bestScore = score;
            best = { x: tx, y: ty };
          }
        }
      }
      if (best) break;
    }

    if (best) {
      player.x = best.x;
      player.y = best.y;
      return true;
    }
    return false;
  }

  function resetMovementInputs({ clearTargets = true } = {}) {
    Object.keys(keysHeld).forEach((k) => {
      keysHeld[k] = false;
    });
    stuckWatchdog.timer = 0;
    stuckWatchdog.collisionTicks = 0;
    stuckWatchdog.hadCollisionThisTick = false;
    if (clearTargets) {
      actorState.moveTarget = null;
      actorState.interactTarget = null;
    }
    if (actorState.attackAnimTimer <= 0) {
      actorState.pose = 'idle';
    }
  }

  // ==========================================================================
  // 입력 처리 (마우스 클릭 이동/타겟팅, 터치, WASD/방향키, 단축키)
  // ==========================================================================
  function bindInputEvents() {
    canvas.addEventListener('pointerdown', (e) => {
      if (!player) return;
      SoundEngine.unlock();
      // 모달 열려있으면 무시
      const modalOpen = !document.getElementById('modalBackdrop').classList.contains('hidden');
      if (modalOpen) return;

      const rect = canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      handleCanvasClick(sx, sy);
    });

    window.addEventListener('keydown', (e) => {
      if (!player) return;
      // 입력창·선택창 포커스 중이거나 모달이 열려 있으면 이동/단축키 입력 무시
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;
      const modalOpen = !document.getElementById('modalBackdrop')?.classList.contains('hidden');
      if (modalOpen) return;

      const k = e.key.toLowerCase();
      keysHeld[k] = true;

      // 1~8번 퀵슬롯 단축키
      if (k >= '1' && k <= '8') {
        e.preventDefault();
        useQuickslot(Number(k));
      } else if (k === 'q') {
        e.preventDefault();
        useSecondarySkill();
      } else if (k === 'f') {
        e.preventDefault();
        pickupNearestOrInteract();
      } else if (k === ' ') {
        e.preventDefault();
        toggleAutoHunt();
      } else if (k === 'i') {
        callbacks.onOpenModal('inventory');
      } else if (k === 'e') {
        callbacks.onOpenModal('equipment');
      } else if (k === 'p') {
        callbacks.onOpenModal('polymorph');
      } else if (k === 'b') {
        callbacks.onOpenModal('shop');
      } else if (k === 'r') {
        callbacks.onOpenModal('ranking');
      } else if (k === 'o') {
        callbacks.onOpenModal('autosetting');
      }
    });

    window.addEventListener('keyup', (e) => {
      keysHeld[e.key.toLowerCase()] = false;
    });

    window.addEventListener('focusin', (e) => {
      const tag = e.target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
        resetMovementInputs({ clearTargets: false });
      }
    });

    window.addEventListener('blur', () => {
      resetMovementInputs({ clearTargets: true });
    });

    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        resetMovementInputs({ clearTargets: true });
      }
    });

    window.addEventListener('pointercancel', () => {
      resetMovementInputs({ clearTargets: false });
    });

    window.addEventListener('touchend', () => {
      resetMovementInputs({ clearTargets: false });
    });

    window.addEventListener('touchcancel', () => {
      resetMovementInputs({ clearTargets: false });
    });
  }

  function handleCanvasClick(sx, sy) {
    const map = GameData.MAPS[player.mapId];

    // 1. 몬스터 클릭 판정 (깊이 역순으로 화면 앞쪽 객체 우선)
    const sortedMobs = [...monsters].sort((a, b) => (b.x + b.y) - (a.x + a.y));
    for (const mob of sortedMobs) {
      const pos = worldToScreen(mob.x, mob.y);
      const hitW = mob.tpl.isBoss ? 46 : 30;
      const hitH = mob.tpl.isBoss ? 86 : 62;
      if (Math.abs(sx - pos.sx) <= hitW && sy >= pos.sy - hitH && sy <= pos.sy + 12) {
        actorState.targetMonster = mob;
        actorState.moveTarget = null;
        actorState.interactTarget = null;
        groundEffects.push({ type: 'target_ping', x: mob.x, y: mob.y, life: 0.35, maxLife: 0.35 });
        return;
      }
    }

    // 2. 마을 NPC 클릭 판정
    for (const npc of map.npcs) {
      const pos = worldToScreen(npc.x, npc.y);
      if (Math.abs(sx - pos.sx) <= 32 && sy >= pos.sy - 66 && sy <= pos.sy + 14) {
        actorState.targetMonster = null;
        actorState.moveTarget = null;
        actorState.interactTarget = { kind: 'npc', ref: npc };
        groundEffects.push({ type: 'move_marker', x: npc.x, y: npc.y, life: 0.6, maxLife: 0.6 });
        return;
      }
    }

    // 3. 포탈 클릭 판정
    for (const portal of map.portals) {
      const pos = worldToScreen(portal.x, portal.y);
      if (Math.abs(sx - pos.sx) <= 42 && sy >= pos.sy - 72 && sy <= pos.sy + 20) {
        actorState.targetMonster = null;
        actorState.moveTarget = null;
        actorState.interactTarget = { kind: 'portal', ref: portal };
        groundEffects.push({ type: 'move_marker', x: portal.x, y: portal.y, life: 0.6, maxLife: 0.6 });
        return;
      }
    }

    // 4. 바닥 드롭 아이템 클릭 판정
    for (const drop of groundDrops) {
      const pos = worldToScreen(drop.x, drop.y);
      if (Math.abs(sx - pos.sx) <= 26 && Math.abs(sy - (pos.sy - 10)) <= 24) {
        actorState.targetMonster = null;
        actorState.interactTarget = { kind: 'drop', ref: drop };
        return;
      }
    }

    // 5. 일반 바닥 클릭 이동 (초록색 이동 마커 표시!)
    const { wx, wy } = screenToWorld(sx, sy);
    const maxW = map.width || map.size;
    const maxH = map.height || map.size;
    const clampedX = Math.max(1.8, Math.min(maxW - 1.8, wx));
    const clampedY = Math.max(1.8, Math.min(maxH - 1.8, wy));

    // 수동 조작 시 자동사냥 중이어도 클릭 지점으로 자연스럽게 이동 우선
    actorState.targetMonster = null;
    actorState.interactTarget = null;
    actorState.moveTarget = { x: clampedX, y: clampedY };
    groundEffects.push({
      type: 'move_marker',
      x: clampedX,
      y: clampedY,
      life: 0.75,
      maxLife: 0.75
    });
  }

  // ==========================================================================
  // 메인 게임 루프 (Update & Render)
  // ==========================================================================
  function gameLoop(now) {
    if (!running) return;
    const dt = Math.max(0, Math.min(0.05, (now - lastTime) / 1000));
    lastTime = now;
    worldTime += dt;

    frameTimestamps.push(now);
    const fpsCutoff = now - 1000;
    while (frameTimestamps.length > 0 && frameTimestamps[0] < fpsCutoff) {
      frameTimestamps.shift();
    }
    currentFps = frameTimestamps.length;

    try {
      if (player) {
        updateTimersAndBuffs(dt);
        updateAutoPotionAndReturn();
        updatePlayerControlAndAI(dt);
        updateMonsters(dt);
        updateProjectiles(dt);
        updateDropsAndParticles(dt);
        const wallNow = Date.now();
        RealtimeClient.sendMove(buildPresenceProfile(), wallNow);
        if (
          player.mapId !== lastSnapshotMap ||
          Math.abs(player.x - lastSnapshotX) > 0.02 ||
          Math.abs(player.y - lastSnapshotY) > 0.02
        ) {
          SessionManager.recordPositionSnapshot(player, session.secretCode);
          lastSnapshotX = player.x;
          lastSnapshotY = player.y;
          lastSnapshotMap = player.mapId;
        }
        RemotePlayers.update(dt, wallNow);
        updateCamera(dt);
        renderWorld();
        renderMinimap();
        callbacks.onHudUpdate();
      }
    } catch (err) {
      console.error('Frame error:', err);
    }

    requestAnimationFrame(gameLoop);
  }

  function updateTimersAndBuffs(dt) {
    if (actorState.attackCooldown > 0) actorState.attackCooldown -= dt;
    if (actorState.attackAnimTimer > 0) actorState.attackAnimTimer -= dt;
    if (actorState.primarySkillCd > 0) actorState.primarySkillCd -= dt;
    if (actorState.secondarySkillCd > 0) actorState.secondarySkillCd -= dt;
    if (actorState.potionCd > 0) actorState.potionCd -= dt;
    if (actorState.portalCd > 0) actorState.portalCd -= dt;
    if (actorState.hitFlashTimer > 0) actorState.hitFlashTimer -= dt;

    let buffExpired = false;
    if (player.buffs.hasteRemainSec > 0) {
      player.buffs.hasteRemainSec = Math.max(0, player.buffs.hasteRemainSec - dt);
      if (player.buffs.hasteRemainSec === 0) {
        log('속도 향상 물약의 가속 효과가 종료되었습니다.', 'info');
        buffExpired = true;
      }
    }

    if (player.polymorph.activeId && player.polymorph.remainSec > 0) {
      player.polymorph.remainSec = Math.max(0, player.polymorph.remainSec - dt);
      if (player.polymorph.remainSec === 0) {
        player.polymorph.activeId = null;
        log('변신 시간이 종료되어 본래의 모습으로 돌아왔습니다.', 'info');
        buffExpired = true;
      }
    }

    if (buffExpired) recalcStats();

    // 자연 회복 (속삭임 섬 안전지대에서는 고속 회복!)
    const map = GameData.MAPS[player.mapId];
    const hpRegen = map.isSafeZone ? derivedStats.maxHp * 0.10 : derivedStats.maxHp * 0.008;
    const mpRegen = map.isSafeZone
      ? derivedStats.maxMp * 0.14
      : (player.classId === 'wizard' ? 3.2 : 1.4);

    player.hp = Math.min(derivedStats.maxHp, player.hp + hpRegen * dt);
    player.mp = Math.min(derivedStats.maxMp, player.mp + mpRegen * dt);

    // 15초마다 자동 저장
    autoSaveTimer += dt;
    if (autoSaveTimer >= 15) {
      autoSaveTimer = 0;
      saveCurrentCharacter(true);
    }

    // 몬스터 리스폰 큐 처리 (모든 비안전 필드 맵 지원)
    if (map && !map.isSafeZone) {
      for (let i = respawnQueue.length - 1; i >= 0; i--) {
        respawnQueue[i].timer -= dt;
        if (respawnQueue[i].timer <= 0) {
          spawnMonsterInZone(respawnQueue[i].zone, undefined, map);
          respawnQueue.splice(i, 1);
        }
      }
    }
  }

  // 자동 물약 (기본 HP 70% 이하) & 자동 귀환 (기본 HP 25% 이하)
  function updateAutoPotionAndReturn() {
    if (!player || !derivedStats || player.hp <= 0) return;
    const hpPct = (player.hp / derivedStats.maxHp) * 100;
    const curMap = GameData.MAPS[player.mapId];

    // 1. 긴급 자동 귀환 (사냥터에서만 발동)
    if (curMap && !curMap.isSafeZone && hpPct <= player.autoSettings.autoReturnPct) {
      if ((player.consumables.return_scroll || 0) > 0) {
        if (actorState.autoHunt) {
          actorState.autoHunt = false;
        }
        useConsumableItem('return_scroll', true);
        log(`[자동 귀환] HP가 ${player.autoSettings.autoReturnPct}% 이하로 떨어져 귀환 두루마리를 자동 사용했습니다!`, 'warn');
        return;
      }
    }

    // 2. 자동 회복약 복용
    if (hpPct <= player.autoSettings.autoPotionPct && actorState.potionCd <= 0) {
      if ((player.consumables.red_potion || 0) > 0) {
        useConsumableItem('red_potion', true);
      } else if ((player.consumables.conc_potion || 0) > 0) {
        useConsumableItem('conc_potion', true);
      }
    }
  }

  // 플레이어 이동 / 타겟 추적 / 자동사냥 AI
  function updatePlayerControlAndAI(dt) {
    const map = GameData.MAPS[player.mapId];
    let moved = false;
    let hasMoveIntent = false;
    let intentDx = 0;
    let intentDy = 0;
    stuckWatchdog.hadCollisionThisTick = false;
    if (stuckWatchdog.cooldown > 0) {
      stuckWatchdog.cooldown = Math.max(0, stuckWatchdog.cooldown - dt);
    }

    // 이동 처리 전 구조물 겹침 선제 점검 및 강제 탈출
    ensurePlayerUnstuck(map);
    if (!stuckWatchdog.initialized) {
      stuckWatchdog.anchorX = player.x;
      stuckWatchdog.anchorY = player.y;
      stuckWatchdog.initialized = true;
    }

    // 주변 드롭 아이템 근접 자동 획득
    for (let i = groundDrops.length - 1; i >= 0; i--) {
      const d = groundDrops[i];
      if (Math.hypot(player.x - d.x, player.y - d.y) <= 1.35) {
        collectDrop(i);
      }
    }

    // 포탈 위에 도달 시 이동 (마우스 클릭, WASD 이동, 자동사냥 모두 즉시 작동)
    if (actorState.portalCd <= 0) {
      for (const portal of map.portals) {
        if (Math.hypot(player.x - portal.x, player.y - portal.y) <= 1.1) {
          SoundEngine.playTeleport();
          enterMap(portal.targetMap, portal.targetX, portal.targetY);
          return;
        }
      }
    }

    // 1. 키보드 WASD / 방향키 직접 이동 체크
    let screenDx = 0;
    let screenDy = 0;
    if (keysHeld['arrowup'] || (keysHeld['w'] && !actorState.typing)) screenDy -= 1;
    if (keysHeld['arrowdown'] || keysHeld['s']) screenDy += 1;
    if (keysHeld['arrowleft'] || keysHeld['a']) screenDx -= 1;
    if (keysHeld['arrowright'] || keysHeld['d']) screenDx += 1;

    if (screenDx !== 0 || screenDy !== 0) {
      // 화면 방향 -> 아이소메트릭 월드 벡터 변환
      const wxDir = screenDy + screenDx;
      const wyDir = screenDy - screenDx;
      const len = Math.hypot(wxDir, wyDir) || 1;
      hasMoveIntent = true;
      intentDx = wxDir / len;
      intentDy = wyDir / len;
      actorState.moveTarget = null;
      actorState.interactTarget = null;
      if (screenDx !== 0) actorState.facing = screenDx > 0 ? 1 : -1;
      moved = stepMove(map, intentDx * derivedStats.moveSpeed * dt, intentDy * derivedStats.moveSpeed * dt);
    } else {
      // 2. 상호작용 타겟 (NPC / 포탈 / 드롭 아이템) 추적
      if (actorState.interactTarget) {
        const { kind, ref } = actorState.interactTarget;
        const stopDist = kind === 'npc' ? 1.85 : 0.9;
        const dist = Math.hypot(ref.x - player.x, ref.y - player.y);
        if (dist <= stopDist) {
          if (kind === 'npc') {
            callbacks.onOpenModal(ref.modal);
            actorState.interactTarget = null;
          } else if (kind === 'portal') {
            SoundEngine.playTeleport();
            enterMap(ref.targetMap, ref.targetX, ref.targetY);
            return;
          } else if (kind === 'drop') {
            const idx = groundDrops.indexOf(ref);
            if (idx >= 0) collectDrop(idx);
            actorState.interactTarget = null;
          }
        } else {
          hasMoveIntent = true;
          intentDx = ref.x - player.x;
          intentDy = ref.y - player.y;
          moved = moveToward(map, ref.x, ref.y, dt);
        }
      }
      // 3. 타겟 몬스터 추적 & 공격
      else if (actorState.targetMonster) {
        const mob = actorState.targetMonster;
        if (!monsters.includes(mob) || mob.hp <= 0) {
          actorState.targetMonster = null;
        } else {
          const dist = Math.hypot(mob.x - player.x, mob.y - player.y);
          facePoint(mob.x, mob.y);

          if (dist <= derivedStats.attackRange) {
            // 사거리 내 공격 또는 자동 스킬
            if (actorState.autoHunt && player.autoSettings.autoUseSkill) {
              tryAutoCastSkills();
            }
            if (actorState.attackCooldown <= 0) {
              performNormalAttack(mob);
            }
          } else {
            hasMoveIntent = true;
            intentDx = mob.x - player.x;
            intentDy = mob.y - player.y;
            moved = moveToward(map, mob.x, mob.y, dt);
          }
        }
      }
      // 4. 바닥 클릭 지점으로 이동
      else if (actorState.moveTarget) {
        const dist = Math.hypot(actorState.moveTarget.x - player.x, actorState.moveTarget.y - player.y);
        if (dist <= 0.22) {
          actorState.moveTarget = null;
        } else {
          hasMoveIntent = true;
          intentDx = actorState.moveTarget.x - player.x;
          intentDy = actorState.moveTarget.y - player.y;
          moved = moveToward(map, actorState.moveTarget.x, actorState.moveTarget.y, dt);
        }
      }
      // 5. [AUTO] 자동사냥 AI 탐색
      else if (actorState.autoHunt) {
        runAutoHuntBrain(map, dt);
      }
    }

    // 끼임 감시 워치독 (0.6초 이상 이동 입력 활성 + 실질 변위 미달 + 연속 충돌 시 인접 안전 좌표 탈출)
    if (hasMoveIntent) {
      const disp = Math.hypot(player.x - stuckWatchdog.anchorX, player.y - stuckWatchdog.anchorY);
      if (disp >= STUCK_MIN_DISP * 2.4) {
        stuckWatchdog.timer = 0;
        stuckWatchdog.collisionTicks = 0;
        stuckWatchdog.anchorX = player.x;
        stuckWatchdog.anchorY = player.y;
      } else if (!moved || stuckWatchdog.hadCollisionThisTick) {
        stuckWatchdog.timer += dt;
        stuckWatchdog.collisionTicks += 1;
        if (
          stuckWatchdog.timer >= STUCK_WATCHDOG_SEC &&
          stuckWatchdog.collisionTicks >= 3 &&
          stuckWatchdog.cooldown <= 0
        ) {
          const nudged = nudgePlayerFromStuck(map, intentDx, intentDy);
          if (nudged) moved = true;
          stuckWatchdog.timer = 0;
          stuckWatchdog.collisionTicks = 0;
          stuckWatchdog.cooldown = 0.45;
          stuckWatchdog.anchorX = player.x;
          stuckWatchdog.anchorY = player.y;
        }
      }
    } else {
      stuckWatchdog.timer = 0;
      stuckWatchdog.collisionTicks = 0;
      stuckWatchdog.anchorX = player.x;
      stuckWatchdog.anchorY = player.y;
    }

    // 애니메이션 상태 결정
    actorState.animTimer += dt;
    if (actorState.attackAnimTimer > 0) {
      actorState.pose = 'attack';
    } else if (moved) {
      actorState.pose = 'walk';
    } else {
      actorState.pose = 'idle';
    }
  }

  function runAutoHuntBrain(map, dt) {
    // 거점에서 AUTO를 켜면 잿빛 숲 포탈로 자동 이동!
    if (map.id === 'whisper_isle') {
      const portal = map.portals[0];
      if (portal) {
        moveToward(map, portal.x, portal.y, dt);
        actorState.pose = 'walk';
      }
      return;
    }

    // 1) 자가 치유 스킬 보유 직업(엘프/위자드)은 체력 62% 이하일 때 자동 회복 시전
    if (player.autoSettings.autoUseSkill && (player.hp / derivedStats.maxHp) < 0.62) {
      const cls = GameData.CLASSES[player.classId];
      if (cls.secondarySkill && actorState.secondarySkillCd <= 0 && player.mp >= cls.secondarySkill.mpCost) {
        useSecondarySkill();
      }
    }

    // 2) 주변 전리품 우선 줍기
    if (player.autoSettings.autoLoot && groundDrops.length > 0) {
      let nearestDrop = null;
      let minDropDist = 5.2;
      groundDrops.forEach((d) => {
        const dist = Math.hypot(d.x - player.x, d.y - player.y);
        if (dist < minDropDist) {
          minDropDist = dist;
          nearestDrop = d;
        }
      });
      if (nearestDrop) {
        actorState.interactTarget = { kind: 'drop', ref: nearestDrop };
        return;
      }
    }

    // 3) 가장 가까운 몬스터 탐색 (저레벨일 때는 보스보다 일반몹 우선, 보스가 이미 근접했으면 응전)
    let bestMob = null;
    let bestScore = Infinity;
    for (const mob of monsters) {
      if (mob.hp <= 0) continue;
      const dist = Math.hypot(mob.x - player.x, mob.y - player.y);
      let score = dist;
      if (mob.tpl.isBoss && player.level < 4 && dist > 4.5) {
        score += 25; // 초반 저레벨 자동사냥 보호
      }
      if (score < bestScore) {
        bestScore = score;
        bestMob = mob;
      }
    }

    if (bestMob) {
      actorState.targetMonster = bestMob;
    }
  }

  function tryAutoCastSkills() {
    const cls = GameData.CLASSES[player.classId];
    if ((player.hp / derivedStats.maxHp) < 0.60 && cls.secondarySkill) {
      if (actorState.secondarySkillCd <= 0 && player.mp >= cls.secondarySkill.mpCost) {
        useSecondarySkill();
        return;
      }
    }
    if (
      actorState.primarySkillCd <= 0 &&
      player.mp >= cls.primarySkill.mpCost * 1.4 &&
      actorState.targetMonster
    ) {
      usePrimarySkill();
    }
  }

  function facePoint(tx, ty) {
    const pScreen = worldToIso(player.x, player.y);
    const tScreen = worldToIso(tx, ty);
    if (Math.abs(tScreen.ix - pScreen.ix) > 2) {
      actorState.facing = tScreen.ix >= pScreen.ix ? 1 : -1;
    }
  }

  function moveToward(map, tx, ty, dt) {
    facePoint(tx, ty);
    const dx = tx - player.x;
    const dy = ty - player.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 0.05) return false;
    const step = Math.min(dist, derivedStats.moveSpeed * dt);
    return stepMove(map, (dx / dist) * step, (dy / dist) * step);
  }

  function stepMove(map, vx, vy) {
    const speedLen = Math.hypot(vx, vy);
    if (speedLen <= 1e-6) return false;

    const slideRadius = Math.max(0.24, PLAYER_COLLISION_RADIUS - COLLISION_SKIN_EPS);
    if (isBlockedByProp(map, player.x, player.y, slideRadius)) {
      ensurePlayerUnstuck(map);
    }

    const nx = player.x + vx;
    const ny = player.y + vy;
    if (!isBlockedByProp(map, nx, ny, slideRadius)) {
      player.x = nx;
      player.y = ny;
      return true;
    }

    stuckWatchdog.hadCollisionThisTick = true;

    // 1) X/Y 축 분리 벽면 슬라이딩 (통과 가능한 축 방향으로 감속 없이 부드럽게 이동)
    const canSlideX = Math.abs(vx) > 1e-5 && !isBlockedByProp(map, player.x + vx, player.y, slideRadius);
    const canSlideY = Math.abs(vy) > 1e-5 && !isBlockedByProp(map, player.x, player.y + vy, slideRadius);

    if (canSlideX && (!canSlideY || Math.abs(vx) >= Math.abs(vy))) {
      const fullX = player.x + Math.sign(vx) * speedLen;
      player.x = !isBlockedByProp(map, fullX, player.y, slideRadius) ? fullX : player.x + vx;
      return true;
    }
    if (canSlideY) {
      const fullY = player.y + Math.sign(vy) * speedLen;
      player.y = !isBlockedByProp(map, player.x, fullY, slideRadius) ? fullY : player.y + vy;
      return true;
    }
    if (canSlideX) {
      const fullX = player.x + Math.sign(vx) * speedLen;
      player.x = !isBlockedByProp(map, fullX, player.y, slideRadius) ? fullX : player.x + vx;
      return true;
    }

    // 2) 원형 구조물 정면 충돌 시 접선(tangent) 방향 슬라이딩 우회
    const hit = findPropOverlap(map, nx, ny, slideRadius);
    const tangents = hit
      ? [
          { tx: -hit.ny, ty: hit.nx },
          { tx: hit.ny, ty: -hit.nx }
        ]
      : [
          { tx: -vy / speedLen, ty: vx / speedLen },
          { tx: vy / speedLen, ty: -vx / speedLen }
        ];
    tangents.sort((a, b) => (b.tx * vx + b.ty * vy) - (a.tx * vx + a.ty * vy));

    for (const scale of [1.0, 0.65]) {
      for (const t of tangents) {
        const cx = player.x + t.tx * speedLen * scale;
        const cy = player.y + t.ty * speedLen * scale;
        if (!isBlockedByProp(map, cx, cy, slideRadius)) {
          player.x = cx;
          player.y = cy;
          return true;
        }
      }
    }
    return false;
  }

  // ==========================================================================
  // 전투 시스템: 일반 공격, 투사체, 직업 스킬 4종, 데미지 팝업 & 타격감
  // ==========================================================================
  function performNormalAttack(mob) {
    const cls = GameData.CLASSES[player.classId];
    actorState.attackCooldown = derivedStats.attackInterval;
    actorState.attackAnimTimer = Math.min(0.32, derivedStats.attackInterval * 0.75);
    facePoint(mob.x, mob.y);

    if (cls.attackType === 'bow') {
      SoundEngine.playBowShoot();
      spawnProjectile({
        fromPlayer: true,
        kind: 'arrow',
        x: player.x,
        y: player.y,
        target: mob,
        speed: 13.5,
        damageMult: 1.0,
        color: '#fde047'
      });
    } else if (cls.attackType === 'magic') {
      // 마법사(wizard) 기본공격(MP 0): 주 타겟 중심 3x3 광역 미니 파이어볼 (주 100%, 주변 45%, 최대 4체)
      SoundEngine.playMagicBolt();
      spawnProjectile({
        fromPlayer: true,
        kind: 'mini_fireball',
        x: player.x,
        y: player.y,
        target: mob,
        targetX: mob.x,
        targetY: mob.y,
        speed: 11.8,
        damageMult: WIZARD_BASIC_PRIMARY_MULT,
        splashMult: WIZARD_BASIC_SPLASH_MULT,
        splashHalfTiles: WIZARD_BASIC_SPLASH_HALF_TILES,
        maxTargets: WIZARD_BASIC_MAX_TARGETS,
        color: '#f97316'
      });
    } else {
      // 근접(철갑기사 / 그림자 암살자) 즉시 타격
      resolvePlayerHitOnMonster(mob, 1.0, {});
    }
  }

  function resolvePlayerHitOnMonster(mob, damageMult = 1.0, opts = {}) {
    if (!mob || mob.hp <= 0) return;

    // 명중 판정 (스킬은 필중)
    if (!opts.guaranteedHit && Math.random() > derivedStats.hitRate) {
      addFloatingText(mob.x, mob.y, 'MISS', 'miss');
      return;
    }

    let isCrit = opts.guaranteedCrit || Math.random() < derivedStats.crit;
    let isDouble = !opts.isSkill && derivedStats.doubleHitChance > 0 && Math.random() < derivedStats.doubleHitChance;

    // Stage 3 쌍곡선 비율 방어 감산 공식 (DEFENSE_CONSTANT = 65)
    const variance = 0.90 + Math.random() * 0.20;
    const finalDmg = calcMeleeDamage({
      atk: derivedStats.atk,
      targetDef: mob.def ?? mob.tpl.def ?? 0,
      damageMult,
      variance,
      isCrit,
      isDouble
    });
    mob.hp = Math.max(0, mob.hp - finalDmg);
    mob.hitFlashTimer = 0.11; // 몹 피격 시 하얀색 플래시!
    mob.provoked = true;

    // 사운드 & 타격 이펙트
    if (!opts.silentSlash) {
      SoundEngine.playSwordSlash(isCrit || isDouble);
    }

    if (isCrit || isDouble || opts.heavyShake) {
      if (!opts.isSplash) {
        triggerShake(opts.heavyShake ? 9 : 4.5, opts.heavyShake ? 0.24 : 0.13);
      }
    } else if (!opts.isSplash) {
      triggerShake(1.8, 0.07);
    }

    if (!opts.suppressBurst) {
      spawnBurstParticles(
        mob.x,
        mob.y,
        isDouble ? '#ef4444' : isCrit ? '#fde047' : '#ffffff',
        isCrit || isDouble ? 13 : 6
      );
    }

    const label = isDouble ? `이중타격! ${finalDmg}` : isCrit ? `${finalDmg}!` : `${finalDmg}`;
    addFloatingText(mob.x, mob.y, label, isCrit || isDouble ? 'crit' : 'normal');

    if (opts.stunDuration && mob.hp > 0) {
      mob.stunTimer = Math.max(mob.stunTimer, opts.stunDuration);
      addFloatingText(mob.x, mob.y - 0.3, '기절!', 'crit');
    }

    if (mob.hp <= 0) {
      handleMonsterDeath(mob);
    }
  }

  // 직업 주력 스킬 (퀵슬롯 8번)
  function usePrimarySkill() {
    if (!player || !derivedStats) return;
    const cls = GameData.CLASSES[player.classId];
    const sk = cls.primarySkill;
    if (!sk) return;

    if (GameData.MAPS[player.mapId]?.isSafeZone) {
      log('안전지대에서는 공격 스킬을 사용할 수 없습니다.', 'info');
      return;
    }
    if (actorState.primarySkillCd > 0) {
      log(`[${sk.name}] 재사용 대기시간이 ${actorState.primarySkillCd.toFixed(1)}초 남았습니다.`, 'info');
      return;
    }
    if (player.mp < sk.mpCost) {
      log(`MP가 부족하여 [${sk.name}] 스킬을 사용할 수 없습니다.`, 'warn');
      return;
    }

    // 타겟이 없으면 사거리 인근 가장 가까운 몬스터 자동 선택
    let target = actorState.targetMonster;
    if (!target || !monsters.includes(target) || target.hp <= 0) {
      let nearest = null;
      let minD = cls.attackRange + 3.0;
      monsters.forEach((m) => {
        const d = Math.hypot(m.x - player.x, m.y - player.y);
        if (d < minD) {
          minD = d;
          nearest = m;
        }
      });
      if (!nearest) {
        log('주변에 공격할 대상 몬스터가 없습니다.', 'info');
        return;
      }
      target = nearest;
      actorState.targetMonster = target;
    }

    const dist = Math.hypot(target.x - player.x, target.y - player.y);
    const maxCastRange = sk.id === 'shadow_strike' ? 4.2 : derivedStats.attackRange + 0.9;
    if (dist > maxCastRange) {
      log('대상이 사거리 밖에 있어 접근합니다.', 'info');
      return;
    }

    player.mp -= sk.mpCost;
    actorState.primarySkillCd = sk.cooldown;
    actorState.attackAnimTimer = 0.36;
    facePoint(target.x, target.y);
    if (activeCharacterId) {
      RealtimeClient.sendFx({
        id: activeCharacterId,
        type: 'burst',
        map: player.mapId,
        x: Number(target.x.toFixed(2)),
        y: Number(target.y.toFixed(2)),
        color: '#fde047'
      });
    }

    // 1) 철갑기사: 충격 스턴 (2초 기절!)
    if (sk.id === 'shock_stun') {
      SoundEngine.playStunSlam();
      groundEffects.push({
        type: 'stun_wave',
        x: target.x,
        y: target.y,
        radius: 1.5,
        life: 0.45,
        maxLife: 0.45
      });
      resolvePlayerHitOnMonster(target, sk.damageMult, {
        isSkill: true,
        guaranteedHit: true,
        stunDuration: sk.stunDuration,
        heavyShake: true,
        silentSlash: true
      });
      log(`[충격 스턴] ${target.tpl.name}을(를) 강타하여 2초간 기절시켰습니다!`, 'combat');
    }
    // 2) 숲의 엘프: 삼연사 (3연속 고속 화살!)
    else if (sk.id === 'triple_arrow') {
      for (let i = 0; i < 3; i++) {
        setTimeout(() => {
          if (!player || !running) return;
          SoundEngine.playBowShoot();
          spawnProjectile({
            fromPlayer: true,
            kind: 'triple_arrow',
            x: player.x,
            y: player.y,
            target,
            speed: 16.5,
            damageMult: sk.damageMult,
            color: '#4ade80',
            guaranteedHit: true
          });
        }, i * 95);
      }
      log(`[삼연사] ${target.tpl.name}에게 바람의 화살 3연사를 퍼붓습니다!`, 'combat');
    }
    // 3) 흑마법사: 유성 낙하 (하늘에서 유성 낙하 -> 광역 폭발!)
    else if (sk.id === 'meteor_strike') {
      const tx = target.x;
      const ty = target.y;
      groundEffects.push({
        type: 'meteor_fall',
        x: tx,
        y: ty,
        radius: sk.aoeRadius,
        life: 0.35,
        maxLife: 0.35
      });
      setTimeout(() => {
        if (!player || !running) return;
        SoundEngine.playMagicExplosion();
        triggerShake(11, 0.36);
        triggerScreenFlash('rgba(251, 146, 60, 1)', 0.24);
        groundEffects.push({
          type: 'meteor_ring',
          x: tx,
          y: ty,
          radius: sk.aoeRadius,
          life: 0.55,
          maxLife: 0.55,
          color: '#f97316'
        });
        spawnBurstParticles(tx, ty, '#f97316', 32);

        const victims = monsters.filter((m) => m.hp > 0 && Math.hypot(m.x - tx, m.y - ty) <= sk.aoeRadius);
        victims.forEach((m) => {
          resolvePlayerHitOnMonster(m, sk.damageMult, {
            isSkill: true,
            guaranteedHit: true,
            silentSlash: true
          });
        });
      }, 280);
      log(`[유성 낙하] 하늘에서 거대한 화염 유성을 소환합니다!`, 'combat');
    }
    // 4) 그림자 암살자: 그림자 강타 (순간 그림자 돌진 + 확정 치명타 쌍수 참격!)
    else if (sk.id === 'shadow_strike') {
      spawnBurstParticles(player.x, player.y, '#a855f7', 14);
      // 대상 바로 앞까지 그림자 도약
      const ang = Math.atan2(player.y - target.y, player.x - target.x);
      const landX = target.x + Math.cos(ang) * 0.85;
      const landY = target.y + Math.sin(ang) * 0.85;
      const map = GameData.MAPS[player.mapId];
      if (!isBlockedByProp(map, landX, landY, PLAYER_COLLISION_RADIUS)) {
        player.x = landX;
        player.y = landY;
        ensurePlayerUnstuck(map);
      }
      SoundEngine.playStunSlam();
      groundEffects.push({
        type: 'cross_slash',
        x: target.x,
        y: target.y,
        life: 0.35,
        maxLife: 0.35
      });
      resolvePlayerHitOnMonster(target, sk.damageMult, {
        isSkill: true,
        guaranteedHit: true,
        guaranteedCrit: true,
        heavyShake: true
      });
      log(`[그림자 강타] 그림자를 갈라 ${target.tpl.name}에게 치명타 일격을 꽂았습니다!`, 'combat');
    }
  }

  // 보조 회복 스킬 (엘프 '치유의 빛' / 위자드 '상급 회복')
  function useSecondarySkill() {
    if (!player || !derivedStats) return;
    const cls = GameData.CLASSES[player.classId];
    const sk = cls.secondarySkill;
    if (!sk) return;

    if (actorState.secondarySkillCd > 0) {
      log(`[${sk.name}] 대기시간이 ${actorState.secondarySkillCd.toFixed(1)}초 남았습니다.`, 'info');
      return;
    }
    if (player.mp < sk.mpCost) {
      log(`MP가 부족하여 [${sk.name}]을(를) 시전할 수 없습니다.`, 'warn');
      return;
    }

    player.mp -= sk.mpCost;
    actorState.secondarySkillCd = sk.cooldown;
    const healAmt = Math.round(sk.healBase + player.level * sk.healPerLv);
    player.hp = Math.min(derivedStats.maxHp, player.hp + healAmt);

    SoundEngine.playHeal();
    spawnBurstParticles(player.x, player.y, '#4ade80', 18);
    addFloatingText(player.x, player.y, `+${healAmt}`, 'heal');
    log(`[${sk.name}] 생명력을 ${healAmt} 회복했습니다.`, 'exp');
  }

  // ==========================================================================
  // 몬스터 AI & 사망 / 보스 드롭 / 레벨업
  // ==========================================================================
  function updateMonsters(dt) {
    const map = GameData.MAPS[player.mapId];
    if (!map || map.isSafeZone) return;

    const targetInSafe = Boolean(
      map.isSafeZone || map.safe || isPointInSafePad(map, player.x, player.y)
    );

    const canMoveMonster = (nx, ny, radius = 0.35) => {
      if (isPointInSafePad(map, nx, ny)) return false;
      if (isBlockedByProp(map, nx, ny, radius)) return false;
      for (let i = 0; i < map.npcs.length; i++) {
        if (Math.hypot(nx - map.npcs[i].x, ny - map.npcs[i].y) < 1.1) {
          return false;
        }
      }
      return true;
    };

    const aiCtx = {
      target: player && player.hp > 0 ? player : null,
      isTargetInSafeZone: targetInSafe,
      isPointInSafePad: (nx, ny) => isPointInSafePad(map, nx, ny),
      canMoveTo: canMoveMonster,
      countActiveSummons: (summoner) =>
        monsters.filter((m) => m.hp > 0 && m.summonerUid === summoner.uid).length,
      onSummon: (summoner, info) => {
        const aliveTotal = monsters.filter((m) => m.hp > 0).length;
        if (aliveTotal >= 40) return;
        const subTpl = GameData.MONSTERS[info.monsterId];
        if (!subTpl) return;
        const minion = createMonsterState(
          subTpl,
          {
            x: info.x,
            y: info.y,
            homeX: summoner.homeX ?? summoner.x,
            homeY: summoner.homeY ?? summoner.y
          },
          undefined,
          {
            isSummonedMinion: true,
            summonerUid: summoner.uid
          }
        );
        minion.provoked = true;
        monsters.push(minion);
        spawnBurstParticles(info.x, info.y, '#c084fc', 10);
        addFloatingText(info.x, info.y - 0.25, '하수인 소환!', 'crit');
      },
      onAttack: (attacker, atkInfo) => {
        executeMonsterAttack(attacker, atkInfo);
      }
    };

    const snapshot = [...monsters];
    for (const mob of snapshot) {
      if (mob.hp <= 0) continue;
      updateMonsterAI(mob, aiCtx, dt);
    }
  }

  function executeMonsterAttack(mob, atkInfo = null) {
    const kind =
      atkInfo?.kind ||
      (mob.tpl.attackType === 'bow' || mob.tpl.attackType === 'magic'
        ? 'projectile'
        : 'melee');
    const attackType = atkInfo?.attackType || mob.tpl.attackType || 'melee';
    const dmg = Number(atkInfo?.damage ?? mob.tpl.atk ?? 10);

    if (kind === 'projectile') {
      if (attackType === 'magic') {
        spawnProjectile({
          fromPlayer: false,
          kind: 'enemy_magic',
          x: mob.x,
          y: mob.y,
          speed: 9.8,
          atk: dmg,
          color: mob.tpl.id === 'flame_imp' ? '#fb923c' : '#c084fc'
        });
      } else {
        spawnProjectile({
          fromPlayer: false,
          kind: 'bone_arrow',
          x: mob.x,
          y: mob.y,
          speed: 10.5,
          atk: dmg,
          color: '#e5e7eb'
        });
      }
    } else {
      if (mob.tpl.isBoss || attackType === 'boss_flame') {
        groundEffects.push({
          type: 'meteor_ring',
          x: player.x,
          y: player.y,
          radius: 1.4,
          life: 0.35,
          maxLife: 0.35,
          color: '#ef4444'
        });
      }
      applyDamageToPlayer(dmg, Boolean(mob.tpl.isBoss));
    }
  }

  function applyDamageToPlayer(rawAtk, isBossHit = false) {
    if (!player || GameData.MAPS[player.mapId]?.isSafeZone) return;
    // 회피 판정
    if (!isBossHit && Math.random() < 0.08) {
      addFloatingText(player.x, player.y, '회피', 'miss');
      return;
    }

    const variance = 0.90 + Math.random() * 0.20;
    const dmg = calcMeleeDamage({
      atk: rawAtk,
      targetDef: derivedStats.def,
      damageMult: 1.0,
      variance,
      isCrit: false,
      isDouble: false
    });

    player.hp = Math.max(0, player.hp - dmg);
    actorState.hitFlashTimer = 0.09;
    addFloatingText(player.x, player.y, `-${dmg}`, 'player_hit');

    if (isBossHit) {
      triggerShake(5.5, 0.16);
    }

    if (player.hp <= 0) {
      handlePlayerDeath();
    }
  }

  function handlePlayerDeath() {
    if (!player || !derivedStats) return;

    const curLv = Math.max(1, Math.min(MAX_LEVEL, Math.floor(Number(player.level) || 1)));
    const prevExp = Math.max(0, Math.floor(Number(player.exp) || 0));
    const newbieProtected = curLv <= NEWBIE_PROTECT_LEVEL;

    let lostExp = 0;
    if (!newbieProtected && prevExp > 0) {
      const rawPenalty = Math.max(
        1,
        Math.floor(calcExpNeeded(curLv) * DEATH_EXP_PENALTY_RATE)
      );
      lostExp = Math.min(prevExp, rawPenalty);
      player.exp = Math.max(0, prevExp - lostExp);
    } else {
      player.exp = newbieProtected ? prevExp : 0;
    }

    const needed = calcExpNeeded(curLv);
    player.expPct = isMaxLevel(curLv)
      ? 100
      : Number(Math.min(100, (player.exp / Math.max(1, needed)) * 100).toFixed(2));

    actorState.autoHunt = false;
    actorState.targetMonster = null;
    actorState.moveTarget = null;
    actorState.interactTarget = null;
    player.hp = Math.floor(derivedStats.maxHp * 0.65);
    player.mp = Math.floor(derivedStats.maxMp * 0.65);

    SoundEngine.playTeleport();
    enterMap('whisper_isle', undefined, undefined, true);

    let deathMsg = '';
    if (newbieProtected) {
      deathMsg = `🛡 전투 중 쓰러져 [속삭임 섬] 성소로 후송되었습니다. (초보자 보호 Lv.1~${NEWBIE_PROTECT_LEVEL} 적용: 경험치 손실 없음)`;
    } else if (lostExp > 0) {
      deathMsg = `💀 전투 중 쓰러져 [속삭임 섬] 성소로 후송되었습니다. (사망 페널티: 경험치 -${lostExp.toLocaleString()} EXP 차감, 레벨 유지)`;
    } else {
      deathMsg = `💀 전투 중 쓰러져 [속삭임 섬] 성소로 후송되었습니다. (현재 레벨 시작 경험치 0 하한 보호로 레벨 다운 방지)`;
    }

    log(deathMsg, 'warn');
    if (typeof window !== 'undefined' && typeof CustomEvent !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('valtra-player-death', {
          detail: {
            level: curLv,
            newbieProtected,
            lostExp,
            remainExp: player.exp,
            message: deathMsg
          }
        })
      );
    }

    saveCurrentCharacter(true);
    callbacks.onHudUpdate();
  }

  function handleMonsterDeath(mob) {
    const idx = monsters.indexOf(mob);
    if (idx >= 0) monsters.splice(idx, 1);
    if (actorState.targetMonster === mob) {
      actorState.targetMonster = null;
    }

    // 소환된 하수인은 경험치·화폐·아이템 드롭 및 보스 게이지 부여 없이 소멸만 처리 (어뷰징 원천 차단)
    if (mob.isSummonedMinion) {
      spawnBurstParticles(mob.x, mob.y, '#a855f7', 10);
      return;
    }

    // 소환 술사 본체 사망 시 해당 술사가 소환한 생존 하수인도 동반 소멸
    for (let i = monsters.length - 1; i >= 0; i--) {
      const m = monsters[i];
      if (m.summonerUid === mob.uid) {
        m.hp = 0;
        if (actorState.targetMonster === m) {
          actorState.targetMonster = null;
        }
        spawnBurstParticles(m.x, m.y, '#a855f7', 8);
        monsters.splice(i, 1);
      }
    }

    // 리스폰 예약 (일반 몬스터)
    if (!mob.tpl.isBoss && mob.zoneRef) {
      const baseRespawn = Number(mob.zoneRef.respawnSec ?? 6.5);
      respawnQueue.push({
        zone: mob.zoneRef,
        timer: Math.max(2.5, baseRespawn - 1.0 + Math.random() * 2.0)
      });
    }

    // 통계, 성향치(서버 권위 회복 연동), 파티/솔로 경험치 지급
    player.stats.kills = (player.stats.kills || 0) + 1;

    const prevAlign = clampAlignment(player.alignment ?? 500);
    if (prevAlign < 1000) {
      const localRec = calcMonsterAlignmentRecovery({
        currentScore: prevAlign,
        monsterLevel: mob.tpl.level || 1,
        isBoss: Boolean(mob.tpl.isBoss)
      });
      player.alignment = localRec.nextScore;
      socialState.alignmentScore = localRec.nextScore;
      socialState.alignmentTier = localRec.nextTier;

      SocialService.recoverAlignment({
        monsterId: mob.tpl.id || 'monster',
        monsterLevel: mob.tpl.level || 1,
        isBoss: Boolean(mob.tpl.isBoss)
      })
        .then((recRes) => {
          if (recRes?.ok && player) {
            player.alignment = clampAlignment(recRes.alignment_score);
            socialState.alignmentScore = player.alignment;
            socialState.alignmentTier = getAlignmentTier(player.alignment);
            callbacks.onHudUpdate();
            emitSocialStateEvent();
          }
        })
        .catch(() => {});
    }

    const activePartyCount = Number(
      socialState.party?.member_count || socialState.partyMembers?.length || 0
    );
    if (activePartyCount >= 2 && SessionManager.getToken()) {
      distributePartyKillExp(mob.tpl).catch(() => {
        if (player) grantExp(mob.tpl.exp, mob.tpl.name);
      });
    } else {
      grantExp(mob.tpl.exp, mob.tpl.name);
    }

    // 1) 크로니아 금화 바닥 드롭
    const goldAmt = GameData.RULES.rollCurrencyDrop(mob.tpl.goldMin, mob.tpl.goldMax);
    if (goldAmt > 0) {
      spawnGroundDrop({
        kind: 'gold',
        amount: goldAmt,
        name: `${goldAmt.toLocaleString()} 크로니아`,
        iconType: 'gold',
        rarity: 'common',
        x: mob.x + (Math.random() - 0.5) * 0.5,
        y: mob.y + (Math.random() - 0.5) * 0.5
      });
    }

    // 2) 아이템·재료·장비 확률 드롭 (전설 등급은 서버 권위 1일 1회 RPC 경유)
    let legendaryCandidateTpl = null;
    let droppedAnyItem = false;
    const rolledEntries = GameData.RULES.rollDrops(mob.tpl.drops || []);
    rolledEntries.forEach((entry) => {
      const dropId = entry.id || entry.itemId || entry.equipId;
      const qty = GameData.RULES.rollCurrencyDrop(entry.min ?? 1, entry.max ?? 1);
      if (entry.kind === 'equip' || entry.equipId || GameData.EQUIP_TEMPLATES[dropId]) {
        const eTpl = GameData.EQUIP_TEMPLATES[dropId];
        if (!eTpl) return;
        const isLegend = eTpl.rarity === 'legend' || eTpl.grade === 'legendary';
        if (isLegend) {
          if (!legendaryCandidateTpl) {
            legendaryCandidateTpl = eTpl;
          }
          return;
        }
        droppedAnyItem = true;
        spawnGroundDrop({
          kind: 'equip',
          templateId: eTpl.templateId,
          name: eTpl.name,
          iconType: eTpl.iconType,
          rarity: eTpl.rarity,
          x: mob.x + (Math.random() - 0.5) * 0.9,
          y: mob.y + (Math.random() - 0.5) * 0.9
        });
      } else if (GameData.CONSUMABLES[dropId]) {
        const cTpl = GameData.CONSUMABLES[dropId];
        droppedAnyItem = true;
        spawnGroundDrop({
          kind: cTpl.slot === 'material' ? 'material' : 'consumable',
          itemId: cTpl.id,
          amount: qty,
          count: qty,
          name: qty > 1 ? `${cTpl.name} x${qty}` : cTpl.name,
          iconType: cTpl.iconType,
          rarity: cTpl.rarity,
          x: mob.x + (Math.random() - 0.5) * 0.9,
          y: mob.y + (Math.random() - 0.5) * 0.9
        });
      }
    });

    if (droppedAnyItem) {
      SoundEngine.playItemDrop(false);
    } else {
      SoundEngine.playGoldDrop();
    }

    // 필드 보스 처치 보상 & 전광판 알림!
    const curMap = GameData.MAPS[player.mapId];
    if (mob.tpl.isBoss) {
      player.stats.bossKills = (player.stats.bossKills || 0) + 1;
      if (!legendaryCandidateTpl && Math.random() < 0.75) {
        const classLegendMap = {
          knight: ['sword_judgment', 'sword_hellfire', 'armor_goldplate', 'helm_tomblord'],
          elf: ['bow_abyss', 'sword_hellfire', 'armor_goldplate', 'helm_tomblord'],
          wizard: ['staff_ember', 'sword_hellfire', 'armor_goldplate', 'helm_tomblord'],
          dark: ['dual_thunder', 'sword_judgment', 'armor_goldplate', 'helm_tomblord']
        };
        const pool = classLegendMap[player.classId] || ['sword_hellfire'];
        const chosenId = pool[Math.floor(Math.random() * pool.length)];
        legendaryCandidateTpl = GameData.EQUIP_TEMPLATES[chosenId] || null;
      }

      const bossMsg = `★ [보스 토벌] ${player.nickname}님이 필드 보스 '${mob.tpl.name}'를 처치하였습니다! ★`;
      log(bossMsg, 'legend');
      StorageService.pushGlobalNotice(session.secretCode, bossMsg, 'gold');
      SoundEngine.playEnchantSuccess(8);
      saveCurrentCharacter(true);
    } else if (curMap && !curMap.isSafeZone) {
      const bossAlive = monsters.some((m) => m.tpl.isBoss);
      if (!bossAlive) {
        forestBossKillGauge += 1;
        const needed = Number(curMap.killsForBoss ?? 18);
        if (forestBossKillGauge >= needed) {
          forestBossKillGauge = 0;
          spawnFieldBoss();
        }
      }
    }

    // 전설 등급 아이템이 당첨된 경우 즉시 지급하지 않고 서버 권위 일일 상한 RPC 호출
    if (legendaryCandidateTpl) {
      tryClaimLegendaryDrop(legendaryCandidateTpl, mob.tpl.id).catch(() => {});
    }
  }

  function grantExp(amount, mobName) {
    const gain = Math.max(0, Math.floor(Number(amount) || 0));
    if (isMaxLevel(player.level)) {
      player.level = MAX_LEVEL;
      player.exp = 0;
      player.expPct = 100;
      log(`${mobName} 처치! (최고 레벨 Lv.${MAX_LEVEL} MAX 달성 상태)`, 'exp');
      return;
    }

    player.exp = Math.max(0, Math.floor((player.exp || 0) + gain));
    let needed = calcExpNeeded(player.level);
    log(`${mobName} 처치! 경험치 +${gain.toLocaleString()} 획득`, 'exp');

    while (!isMaxLevel(player.level) && player.exp >= needed) {
      player.exp -= needed;
      player.level = Math.min(MAX_LEVEL, player.level + 1);
      recalcStats();
      player.hp = derivedStats.maxHp;
      player.mp = derivedStats.maxMp;

      SoundEngine.playLevelUp();
      triggerScreenFlash('rgba(250, 204, 21, 1)', 0.25);
      spawnBurstParticles(player.x, player.y, '#fde047', 28);
      addFloatingText(player.x, player.y - 0.3, `LEVEL UP! Lv.${player.level}`, 'crit');
      log(`★ 축하합니다! 레벨 ${player.level} 달성! 최대 HP/MP와 공격력이 상승했습니다.`, 'enchant-ok');
      if (activeCharacterId) {
        PresenceManager.updateState(buildPresenceProfile());
        RealtimeClient.sendFx({
          id: activeCharacterId,
          type: 'burst',
          map: player.mapId,
          x: Number(player.x.toFixed(2)),
          y: Number(player.y.toFixed(2)),
          color: '#fde047'
        });
      }

      if (isMaxLevel(player.level)) {
        player.exp = 0;
        break;
      }
      needed = calcExpNeeded(player.level);
    }

    player.expPct = isMaxLevel(player.level)
      ? 100
      : Number(Math.min(100, (player.exp / Math.max(1, needed)) * 100).toFixed(2));
  }

  function spawnGroundDrop(dropObj, targetMapId = player?.mapId) {
    const bucket = getMapDrops(targetMapId || player?.mapId || 'whisper_isle');
    const ttl = Number(dropObj?.ttl ?? 60);
    bucket.push({
      ...dropObj,
      uid: `drop_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      createdAt: Date.now(),
      age: 0,
      ttl,
      life: ttl
    });
  }

  function collectDrop(index) {
    const d = groundDrops[index];
    if (!d) return;
    groundDrops.splice(index, 1);

    if (d.kind === 'gold') {
      player.cur = Math.max(0, Math.floor((player.cur ?? player.gold ?? 0) + d.amount));
      player.gold = player.cur;
      SoundEngine.playGoldDrop();
      log(`💰 ${d.amount.toLocaleString()} 크로니아를 획득했습니다.`, 'gold');
    } else if (d.kind === 'consumable' || d.kind === 'material') {
      const qty = Math.max(1, Math.floor(Number(d.amount ?? d.count ?? 1)));
      player.consumables[d.itemId] = (player.consumables[d.itemId] || 0) + qty;
      SoundEngine.playItemDrop(false);
      log(`📦 [${d.name}] ${qty}개를 획득했습니다.`, 'drop');
    } else if (d.kind === 'equip') {
      const tpl = GameData.EQUIP_TEMPLATES[d.templateId];
      if (!tpl) return;
      const isLegend = tpl.rarity === 'legend' || tpl.grade === 'legendary';
      if (isLegend) {
        tryClaimLegendaryDrop(tpl, d.monsterId || null).catch(() => {});
        return;
      }
      const newEquip = {
        uid: `eq_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        templateId: tpl.templateId,
        itemId: tpl.templateId,
        name: tpl.name,
        slot: tpl.slot,
        equipCategory: tpl.equipCategory,
        iconType: tpl.iconType,
        rarity: tpl.rarity,
        grade: tpl.grade || 'common',
        enchant: 0
      };
      player.bagEquips.push(newEquip);
      SoundEngine.playItemDrop(false);
      log(`⚔ 장비 [${tpl.name}]을(를) 획득했습니다!`, 'drop');
    }

    callbacks.onInventoryChanged();
  }

  // ==========================================================================
  // 투사체 / 파티클 / 플로팅 데미지 갱신
  // ==========================================================================
  function spawnProjectile(p) {
    projectiles.push({ ...p, life: 2.2 });
  }

  function isPowerSaveActive() {
    if (typeof document !== 'undefined' && document.hidden) return true;
    if (
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      return true;
    }
    return false;
  }

  function resolveMiniFireballImpact(p, impactX, impactY) {
    const victims = selectWizardSplashTargets(p.target, monsters, {
      centerX: impactX,
      centerY: impactY,
      halfExtent: p.splashHalfTiles ?? WIZARD_BASIC_SPLASH_HALF_TILES,
      maxTargets: p.maxTargets ?? WIZARD_BASIC_MAX_TARGETS
    });

    const primaryMult = Number(p.damageMult ?? WIZARD_BASIC_PRIMARY_MULT);
    const splashMult = Number(p.splashMult ?? WIZARD_BASIC_SPLASH_MULT);
    for (let i = 0; i < victims.length; i++) {
      const m = victims[i];
      if (!m || m.hp <= 0) continue;
      const isPrimary = m === p.target;
      resolvePlayerHitOnMonster(m, isPrimary ? primaryMult : splashMult, {
        guaranteedHit: p.guaranteedHit,
        silentSlash: true,
        isSplash: !isPrimary,
        suppressBurst: true
      });
    }

    // 상급 유성 낙하보다 작고 간결한 3x3 미니 파이어볼 폭발 연출 (절전 모드 시 파티클 생략)
    groundEffects.push({
      type: 'mini_fireball_burst',
      x: impactX,
      y: impactY,
      radius: p.splashHalfTiles ?? WIZARD_BASIC_SPLASH_HALF_TILES,
      life: 0.24,
      maxLife: 0.24
    });
    if (!isPowerSaveActive()) {
      spawnBurstParticles(impactX, impactY, '#fb923c', 6);
    }
  }

  function updateProjectiles(dt) {
    for (let i = projectiles.length - 1; i >= 0; i--) {
      const p = projectiles[i];
      p.life -= dt;
      if (p.life <= 0) {
        projectiles.splice(i, 1);
        continue;
      }

      const isMiniFireball = p.kind === 'mini_fireball';
      if (p.fromPlayer && p.target && p.target.hp > 0) {
        p.targetX = p.target.x;
        p.targetY = p.target.y;
      }

      if (p.fromPlayer && !isMiniFireball && (!p.target || p.target.hp <= 0)) {
        projectiles.splice(i, 1);
        continue;
      }

      const tx = p.fromPlayer
        ? (p.target && p.target.hp > 0 ? p.target.x : (p.targetX ?? p.x))
        : player.x;
      const ty = p.fromPlayer
        ? (p.target && p.target.hp > 0 ? p.target.y : (p.targetY ?? p.y))
        : player.y;

      const dx = tx - p.x;
      const dy = ty - p.y;
      const dist = Math.hypot(dx, dy);

      if (dist <= 0.42) {
        if (p.fromPlayer) {
          if (isMiniFireball) {
            resolveMiniFireballImpact(p, tx, ty);
          } else {
            resolvePlayerHitOnMonster(p.target, p.damageMult, {
              guaranteedHit: p.guaranteedHit,
              silentSlash: p.kind === 'magic_bolt'
            });
          }
        } else {
          applyDamageToPlayer(p.atk, false);
        }
        projectiles.splice(i, 1);
      } else {
        p.x += (dx / dist) * p.speed * dt;
        p.y += (dy / dist) * p.speed * dt;
        p.angle = Math.atan2(dy, dx);
      }
    }
  }

  function addFloatingText(wx, wy, text, style = 'normal') {
    floatingTexts.push({
      wx,
      wy,
      text,
      style, // 'normal' | 'crit' | 'miss' | 'heal' | 'player_hit'
      age: 0,
      life: style === 'crit' ? 1.05 : 0.82,
      driftX: (Math.random() - 0.5) * 16
    });
  }

  function spawnBurstParticles(wx, wy, color, count = 12) {
    if (isPowerSaveActive()) return;
    for (let i = 0; i < count; i++) {
      const ang = Math.random() * Math.PI * 2;
      const spd = 25 + Math.random() * 75;
      particles.push({
        wx,
        wy,
        ox: 0,
        oy: -18 - Math.random() * 14,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd - 35,
        color,
        size: 2 + Math.floor(Math.random() * 3),
        age: 0,
        life: 0.35 + Math.random() * 0.35
      });
    }
  }

  function updateDropsAndParticles(dt) {
    for (const dropList of groundDropsByMap.values()) {
      for (let i = dropList.length - 1; i >= 0; i--) {
        dropList[i].age += dt;
        dropList[i].ttl = (dropList[i].ttl ?? dropList[i].life ?? 60) - dt;
        dropList[i].life = dropList[i].ttl;
        if (dropList[i].ttl <= 0) {
          dropList.splice(i, 1);
        }
      }
    }

    for (let i = floatingTexts.length - 1; i >= 0; i--) {
      floatingTexts[i].age += dt;
      if (floatingTexts[i].age >= floatingTexts[i].life) floatingTexts.splice(i, 1);
    }

    for (let i = particles.length - 1; i >= 0; i--) {
      const pt = particles[i];
      pt.age += dt;
      pt.ox += pt.vx * dt;
      pt.oy += pt.vy * dt;
      pt.vy += 130 * dt; // 중력
      if (pt.age >= pt.life) particles.splice(i, 1);
    }

    for (let i = groundEffects.length - 1; i >= 0; i--) {
      groundEffects[i].life -= dt;
      if (groundEffects[i].life <= 0) groundEffects.splice(i, 1);
    }
  }

  function updateCamera(dt) {
    const targetIso = worldToIso(player.x, player.y);
    const lerp = Math.min(1, dt * 8.5);
    camera.isoX += (targetIso.ix - camera.isoX) * lerp;
    camera.isoY += (targetIso.iy - camera.isoY) * lerp;

    if (camera.shakeTime > 0) {
      camera.shakeTime = Math.max(0, camera.shakeTime - dt);
      const ratio = camera.shakeTime / (camera.shakeDuration || 0.1);
      const mag = camera.shakeIntensity * ratio;
      camera.offsetX = (Math.random() * 2 - 1) * mag;
      camera.offsetY = (Math.random() * 2 - 1) * mag;
      if (camera.shakeTime === 0) camera.shakeIntensity = 0;
    } else {
      camera.offsetX = 0;
      camera.offsetY = 0;
    }

    if (camera.flashAlpha > 0) {
      camera.flashAlpha = Math.max(0, camera.flashAlpha - dt * 1.1);
    }
  }

  // ==========================================================================
  // 퀵슬롯 / 소모품 / 인챈트(강화) / 변신 / 장비 장착 액션 API
  // ==========================================================================
  function useQuickslot(slotNum) {
    if (!player) return;
    const slotMap = {
      1: 'red_potion',
      2: 'conc_potion',
      3: 'teleport_scroll',
      4: 'return_scroll',
      5: 'weapon_scroll',
      6: 'armor_scroll',
      7: 'haste_potion'
    };

    if (slotNum === 8) {
      usePrimarySkill();
      return;
    }

    const itemId = slotMap[slotNum];
    if (!itemId) return;

    if (itemId === 'weapon_scroll' || itemId === 'armor_scroll') {
      callbacks.onOpenModal('enchant_select', itemId);
    } else {
      useConsumableItem(itemId, false);
    }
  }

  function useConsumableItem(itemId, isAuto = false) {
    const count = player.consumables[itemId] || 0;
    const tpl = GameData.CONSUMABLES[itemId];
    if (!tpl) return false;

    if (count <= 0) {
      if (!isAuto) log(`[${tpl.name}] 수량이 부족합니다. 상점에서 구매할 수 있습니다.`, 'warn');
      return false;
    }

    if (itemId === 'red_potion' || itemId === 'conc_potion') {
      if (actorState.potionCd > 0) return false;
      player.consumables[itemId] -= 1;
      actorState.potionCd = 0.55;
      const heal = tpl.healHp;
      player.hp = Math.min(derivedStats.maxHp, player.hp + heal);
      SoundEngine.playPotionDrink();
      spawnBurstParticles(player.x, player.y, '#f87171', 8);
      addFloatingText(player.x, player.y, `+${heal}`, 'heal');
      if (!isAuto) log(`[${tpl.name}]을(를) 복용하여 HP +${heal} 회복했습니다.`, 'info');
    } else if (itemId === 'haste_potion') {
      player.consumables[itemId] -= 1;
      player.buffs.hasteRemainSec = tpl.duration;
      recalcStats();
      SoundEngine.playPotionDrink();
      spawnBurstParticles(player.x, player.y, '#4ade80', 16);
      log(`[속도 향상 물약] 몸이 가벼워지며 공격속도와 이동속도가 빨라집니다! (300초)`, 'drop');
    } else if (itemId === 'teleport_scroll') {
      player.consumables[itemId] -= 1;
      const map = GameData.MAPS[player.mapId];
      const pos = findWalkablePointNear(map, map.size * 0.5, map.size * 0.5, map.size * 0.36);
      SoundEngine.playTeleport();
      spawnBurstParticles(player.x, player.y, '#93c5fd', 14);
      player.x = pos.x;
      player.y = pos.y;
      ensurePlayerUnstuck(map);
      actorState.moveTarget = null;
      actorState.targetMonster = null;
      triggerScreenFlash('rgba(147, 197, 253, 1)', 0.22);
      spawnBurstParticles(player.x, player.y, '#93c5fd', 18);
      log(`[순간이동 두루마리] 공간이 일그러지며 새로운 위치로 순간이동했습니다.`, 'exp');
    } else if (itemId === 'return_scroll') {
      player.consumables[itemId] -= 1;
      SoundEngine.playTeleport();
      triggerScreenFlash('rgba(147, 197, 253, 1)', 0.26);
      enterMap('whisper_isle');
    }

    callbacks.onInventoryChanged();
    return true;
  }

  // 핵심 강화 시스템: Stage 3 수수료(calcEnchantFee) 및 축복 +1~+3 가중 도약(rollEnchantStep) 완전 연동
  function performEnchant(scrollId, equipUid, customRng = Math.random) {
    const scrollTpl = GameData.CONSUMABLES[scrollId];
    if (!scrollTpl || scrollTpl.kind !== 'scroll_enchant') {
      return { ok: false, code: 'INVALID_SCROLL', msg: '유효하지 않은 강화 두루마리입니다.' };
    }
    if ((player.consumables[scrollId] || 0) <= 0) {
      return { ok: false, code: 'NO_SCROLL', msg: `[${scrollTpl.name}]이(가) 부족합니다.` };
    }

    // 장착 중이거나 가방에 있는 장비 탐색
    let targetItem = null;
    let equippedSlot = null;
    let bagIndex = -1;

    Object.entries(player.equipment).forEach(([slot, eq]) => {
      if (eq && eq.uid === equipUid) {
        targetItem = eq;
        equippedSlot = slot;
      }
    });

    if (!targetItem) {
      bagIndex = player.bagEquips.findIndex((eq) => eq.uid === equipUid);
      if (bagIndex >= 0) targetItem = player.bagEquips[bagIndex];
    }

    if (!targetItem) {
      return { ok: false, code: 'NO_TARGET', msg: '강화할 대상 장비를 찾을 수 없습니다.' };
    }

    if (scrollTpl.enchantTarget !== 'any' && scrollTpl.enchantTarget !== targetItem.equipCategory) {
      return {
        ok: false,
        code: 'WRONG_CATEGORY',
        msg: scrollTpl.enchantTarget === 'weapon'
          ? '무기 강화 두루마리는 무기에만 사용할 수 있습니다.'
          : '방어구 강화 두루마리는 방어구에만 사용할 수 있습니다.'
      };
    }

    const equipTpl = GameData.EQUIP_TEMPLATES[targetItem.templateId || targetItem.itemId] || null;
    const oldEnchant = Math.max(0, Math.floor(Number(targetItem.enchant) || 0));
    const isBlessed = Boolean(scrollTpl.blessed);
    const maxEnhance =
      Number(equipTpl?.maxEnhance) ||
      (targetItem.equipCategory === 'weapon' ? 12 : 10);

    if (oldEnchant >= maxEnhance) {
      return {
        ok: false,
        code: 'MAX_ENHANCE_REACHED',
        maxEnhance,
        msg: `[+${oldEnchant} ${targetItem.name}]은(는) 이미 최대 강화 상한(+${maxEnhance})에 도달했습니다.`
      };
    }

    const fee = calcEnchantFee(
      {
        grade: equipTpl?.grade || targetItem.grade,
        rarity: equipTpl?.rarity || targetItem.rarity,
        enchant: oldEnchant
      },
      isBlessed
    );
    const curBalance = Math.max(0, Math.floor(Number(player.cur ?? player.gold ?? 0)));
    if (curBalance < fee) {
      const shortMsg = `강화 수수료가 부족합니다. (필요: ${fee.toLocaleString()} 크로니아 / 보유: ${curBalance.toLocaleString()} 크로니아)`;
      log(`⚠ ${shortMsg}`, 'warn');
      return {
        ok: false,
        code: 'INSUFFICIENT_FEE',
        fee,
        curBalance,
        msg: shortMsg
      };
    }

    const rngFn = typeof customRng === 'function' ? customRng : Math.random;
    const roll = rollEnchantStep(
      targetItem.equipCategory,
      oldEnchant,
      isBlessed,
      rngFn,
      maxEnhance
    );

    if (!roll.canAttempt) {
      return {
        ok: false,
        code: 'MAX_ENHANCE_REACHED',
        maxEnhance,
        msg: `최대 강화 단계(+${maxEnhance})를 초과할 수 없습니다.`
      };
    }

    // 수수료 및 두루마리 1장 차감
    player.cur = curBalance - fee;
    player.gold = player.cur;
    player.consumables[scrollId] -= 1;

    if (roll.success) {
      const stepGain = roll.step;
      targetItem.enchant = roll.nextEnchant;
      targetItem.enhance = roll.nextEnchant;
      player.stats.maxEnchantReached = Math.max(
        player.stats.maxEnchantReached || 0,
        targetItem.enchant
      );

      recalcStats();
      SoundEngine.playEnchantSuccess(targetItem.enchant);
      spawnBurstParticles(player.x, player.y, '#fde047', targetItem.enchant >= 7 ? 36 : 18);

      const jumpNote = isBlessed
        ? stepGain > 1
          ? ` (축복 +${stepGain} 도약 대성공!!)`
          : ' (축복 +1 상승)'
        : '';
      const okMsg = `✨ [+${oldEnchant} ${targetItem.name}] ➔ [+${targetItem.enchant} ${targetItem.name}] 강화 성공!${jumpNote} (수수료 -${fee.toLocaleString()} 크로니아)`;
      log(okMsg, 'enchant-ok');

      if (targetItem.enchant >= 7) {
        triggerShake(7.5, 0.28);
        triggerScreenFlash('rgba(255, 215, 70, 1)', 0.36);
        addFloatingText(player.x, player.y - 0.3, `+${targetItem.enchant} 강화 성공!`, 'crit');
        const globalMsg = `★ [강화 성공] ${player.nickname}님이 +${targetItem.enchant} ${targetItem.name} 강화에 성공하였습니다! ★`;
        StorageService.pushGlobalNotice(session.secretCode, globalMsg, 'gold');
      }

      saveCurrentCharacter(true);
      callbacks.onInventoryChanged();
      return {
        ok: true,
        result: 'success',
        oldEnchant,
        newEnchant: targetItem.enchant,
        stepGain,
        fee,
        isBlessed,
        maxEnhance,
        item: targetItem
      };
    }

    // 강화 실패 -> 푸른 빛을 내며 장비 증발 및 영구 삭제
    const lostName = `+${oldEnchant} ${targetItem.name}`;
    if (equippedSlot) {
      player.equipment[equippedSlot] = null;
    } else if (bagIndex >= 0) {
      player.bagEquips.splice(bagIndex, 1);
    }

    recalcStats();
    SoundEngine.playEnchantVaporize();
    triggerShake(9.5, 0.34);
    triggerScreenFlash('rgba(96, 165, 250, 1)', 0.34);
    spawnBurstParticles(player.x, player.y, '#93c5fd', 32);
    addFloatingText(player.x, player.y - 0.2, '장비 증발...', 'miss');

    const vaporMsg = `💠 강화에 실패하여 장비가 푸른 빛을 내며 증발했습니다! (${lostName}, 수수료 -${fee.toLocaleString()} 크로니아)`;
    log(vaporMsg, 'enchant-vapor');

    if (oldEnchant >= 6) {
      const globalVapor = `☠ [장비 증발] ${player.nickname}님의 ${lostName}이(가) 푸른 빛을 내며 증발했습니다...`;
      StorageService.pushGlobalNotice(session.secretCode, globalVapor, 'red');
    }

    saveCurrentCharacter(true);
    callbacks.onInventoryChanged();
    return {
      ok: true,
      result: 'vaporized',
      oldEnchant,
      fee,
      isBlessed,
      lostName
    };
  }

  // 장비 장착 / 해제
  function equipItemFromBag(uid) {
    const idx = player.bagEquips.findIndex((e) => e.uid === uid);
    if (idx < 0) return { ok: false, msg: '장비를 찾을 수 없습니다.' };

    const item = player.bagEquips[idx];
    const tpl = GameData.EQUIP_TEMPLATES[item.templateId];
    if (tpl && !tpl.classes.includes(player.classId)) {
      return { ok: false, msg: `${player.className} 직업은 착용할 수 없는 장비입니다.` };
    }

    const prev = player.equipment[item.slot];
    player.bagEquips.splice(idx, 1);
    if (prev) player.bagEquips.push(prev);
    player.equipment[item.slot] = item;

    recalcStats();
    SoundEngine.playItemDrop(item.rarity === 'legend');
    log(`[${item.enchant > 0 ? '+' + item.enchant + ' ' : ''}${item.name}] 장비를 착용했습니다.`, 'info');
    saveCurrentCharacter(true);
    callbacks.onInventoryChanged();
    return { ok: true };
  }

  function unequipSlot(slot) {
    const cur = player.equipment[slot];
    if (!cur) return;
    player.equipment[slot] = null;
    player.bagEquips.push(cur);
    recalcStats();
    log(`[${cur.name}] 장착을 해제했습니다.`, 'info');
    callbacks.onInventoryChanged();
  }

  // 변신 적용 / 해제
  function applyPolymorph(polyId) {
    if (!polyId) {
      player.polymorph.activeId = null;
      player.polymorph.remainSec = 0;
      recalcStats();
      log('변신을 해제했습니다.', 'info');
      if (activeCharacterId) {
        PresenceManager.updateState(buildPresenceProfile());
      }
      callbacks.onInventoryChanged();
      return { ok: true };
    }

    const poly = GameData.POLYMORPHS.find((p) => p.id === polyId);
    if (!poly) return { ok: false, msg: '존재하지 않는 변신입니다.' };

    if ((player.consumables.poly_scroll || 0) <= 0) {
      return { ok: false, msg: '변신 두루마리가 부족합니다. 잡화 상점에서 구매할 수 있습니다.' };
    }

    player.consumables.poly_scroll -= 1;
    player.polymorph.activeId = poly.id;
    player.polymorph.remainSec = poly.duration;
    recalcStats();

    SoundEngine.playTeleport();
    triggerScreenFlash('rgba(192, 132, 252, 1)', 0.28);
    spawnBurstParticles(player.x, player.y, '#c084fc', 26);
    log(`💀 [${poly.name}] 변신 성공! 공격속도 ${poly.atkSpeedMult}배, 이동속도 ${poly.moveSpeedMult}배 증가!`, 'enchant-ok');
    if (activeCharacterId) {
      PresenceManager.updateState(buildPresenceProfile());
    }
    saveCurrentCharacter(true);
    callbacks.onInventoryChanged();
    return { ok: true };
  }

  function pickupNearestOrInteract() {
    if (!player) return;
    if (groundDrops.length > 0) {
      let bestIdx = -1;
      let bestDist = 3.5;
      groundDrops.forEach((d, idx) => {
        const dist = Math.hypot(d.x - player.x, d.y - player.y);
        if (dist < bestDist) {
          bestDist = dist;
          bestIdx = idx;
        }
      });
      if (bestIdx >= 0) {
        if (bestDist <= 1.6) {
          collectDrop(bestIdx);
        } else {
          actorState.interactTarget = { kind: 'drop', ref: groundDrops[bestIdx] };
        }
        return;
      }
    }

    const map = GameData.MAPS[player.mapId];
    for (const npc of map.npcs) {
      if (Math.hypot(npc.x - player.x, npc.y - player.y) <= 2.6) {
        callbacks.onOpenModal(npc.modal);
        return;
      }
    }
    for (const portal of map.portals) {
      if (Math.hypot(portal.x - player.x, portal.y - player.y) <= 2.2) {
        SoundEngine.playTeleport();
        enterMap(portal.targetMap, portal.targetX, portal.targetY);
        return;
      }
    }
  }

  function toggleAutoHunt() {
    actorState.autoHunt = !actorState.autoHunt;
    if (actorState.autoHunt) {
      actorState.moveTarget = null;
      log(`[AUTO] 자동사냥을 시작합니다. (자동 물약: ${player.autoSettings.autoPotionPct}%, 자동 귀환: ${player.autoSettings.autoReturnPct}%)`, 'drop');
    } else {
      actorState.targetMonster = null;
      log(`[AUTO] 자동사냥을 종료했습니다.`, 'info');
    }
    callbacks.onHudUpdate();
    return actorState.autoHunt;
  }

  async function saveCurrentCharacter(silent = false, { force = false } = {}) {
    if (!player || !session.nickname) return;
    if (!force && socialMutationLockCount > 0) {
      return { ok: true, skipped: 'SOCIAL_MUTATION_IN_FLIGHT' };
    }
    const res = await StorageService.saveGame(session.secretCode, session.nickname, session.pin, player);
    if (!res || !res.ok) {
      log('⚠ 서버 저장에 실패했습니다. 상단 경고 배너와 네트워크 상태를 확인해주세요.', 'warn');
    } else {
      autoSaveTimer = 0;
      if (!silent) {
        log('💾 캐릭터 상태가 안전하게 저장되었습니다.', 'exp');
      }
    }
    return res;
  }

  // ==========================================================================
  // Stage 4: 소셜 상태 동기화 · 자산 변동 후 권위 캐릭터 재동기화 · 파티 EXP · 필드 PvP
  // ==========================================================================
  function getSocialState() {
    const score = clampAlignment(player?.alignment ?? socialState.alignmentScore ?? 500);
    return {
      ...socialState,
      mutationInFlight: socialMutationLockCount > 0,
      alignmentScore: score,
      alignmentTier: getAlignmentTier(score)
    };
  }

  function emitSocialStateEvent() {
    if (typeof window !== 'undefined' && typeof CustomEvent !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('valtra-social-updated', {
          detail: getSocialState()
        })
      );
    }
  }

  function hydrateEquipFromRpcRow(row, seq) {
    const tpl = GameData.EQUIP_TEMPLATES[row.item_id] || null;
    const slot = row.equip_slot || tpl?.slot || 'weapon';
    const equipCategory = tpl?.equipCategory || (slot === 'weapon' ? 'weapon' : 'armor');
    const enhanceVal = Math.max(0, Math.floor(Number(row.enhance ?? 0) || 0));
    return {
      uid: `eq_srv_${row.id || seq}_${Math.random().toString(36).slice(2, 6)}`,
      rowId: row.id ?? null,
      bagSlot: row.bag_slot ?? null,
      templateId: row.item_id,
      itemId: row.item_id,
      name: tpl?.name || row.item_id,
      slot,
      equipCategory,
      iconType: tpl?.iconType || (slot === 'weapon' ? 'sword_iron' : 'armor_plate'),
      rarity: tpl?.rarity || 'common',
      grade: tpl?.grade || 'common',
      enchant: enhanceVal,
      enhance: enhanceVal
    };
  }

  async function reloadAuthoritativeCharacter({ preserveLocalPosition = true } = {}) {
    if (!player) return { ok: false, code: 'NO_PLAYER' };
    const token = SessionManager.getToken() || StorageService.getSession()?.token || '';
    if (!token) {
      callbacks.onInventoryChanged();
      callbacks.onHudUpdate();
      emitSocialStateEvent();
      return { ok: true, offline: true };
    }

    const prevLevel = player.level;
    const rpcRes = await SessionManager.callAuthedRpc('api_get_character', {});
    if (!rpcRes || !rpcRes.ok || !rpcRes.character) {
      return rpcRes || { ok: false, code: 'RELOAD_FAILED' };
    }

    const c = rpcRes.character;
    const newLevel = Math.max(1, Math.min(MAX_LEVEL, Math.floor(Number(c.level) || player.level)));
    const newExp = isMaxLevel(newLevel) ? 0 : Math.max(0, Math.floor(Number(c.exp) || 0));
    const needed = Math.max(1, calcExpNeeded(newLevel));

    player.id = c.id || player.id;
    player.level = newLevel;
    player.exp = newExp;
    player.expPct = isMaxLevel(newLevel)
      ? 100
      : Number(Math.min(100, (newExp / needed) * 100).toFixed(2));
    player.cur = Math.max(0, Math.floor(Number(c.cur ?? player.cur ?? 0)));
    player.gold = player.cur;
    if (!player.warehouse) player.warehouse = { cur: 0, gold: 0, equips: [] };
    player.warehouse.cur = Math.max(0, Math.floor(Number(c.warehouse_cur ?? player.warehouse.cur ?? 0)));
    player.warehouse.gold = player.warehouse.cur;
    player.statPoints = Math.max(0, Math.floor(Number(c.stat_points ?? player.statPoints ?? 0)));
    player.powerScore = Math.max(120, Math.floor(Number(c.power_score ?? player.powerScore ?? 120)));
    player.alignment = clampAlignment(rpcRes.alignment ?? player.alignment ?? 500);
    player.guild = rpcRes.guild || null;

    const nextEquip = { weapon: null, helm: null, armor: null, sub: null };
    const nextConsumables = {};
    const nextBagEquips = [];
    const nextWhEquips = [];

    (rpcRes.items || []).forEach((row, idx) => {
      if (!row || !row.item_id) return;
      if (row.equipped) {
        const inst = hydrateEquipFromRpcRow(row, idx);
        if (Object.prototype.hasOwnProperty.call(nextEquip, inst.slot)) {
          nextEquip[inst.slot] = inst;
        }
        return;
      }
      const isKnownCons = Boolean(GameData.CONSUMABLES[row.item_id]);
      const isKnownEquip = Boolean(GameData.EQUIP_TEMPLATES[row.item_id]);
      const isStackable =
        isKnownCons ||
        (!isKnownEquip && !row.equip_slot && (row.bag_slot === null || Number(row.bag_slot) < 50));
      if (isStackable) {
        nextConsumables[row.item_id] = (nextConsumables[row.item_id] || 0) + Math.max(1, Number(row.qty || 1));
      } else {
        nextBagEquips.push(hydrateEquipFromRpcRow(row, idx));
      }
    });

    (rpcRes.warehouse || []).forEach((row, idx) => {
      if (!row || !row.item_id) return;
      nextWhEquips.push(hydrateEquipFromRpcRow(row, 1000 + idx));
    });

    player.equipment = nextEquip;
    player.consumables = nextConsumables;
    player.bagEquips = nextBagEquips;
    player.warehouse.equips = nextWhEquips;

    recalcStats();

    const serverMap = normalizeMapId(c.zone_id || c.last_map || player.mapId);
    if (!preserveLocalPosition && serverMap !== player.mapId) {
      enterMap(serverMap, Number(c.last_x ?? 13), Number(c.last_y ?? 15), true);
    } else {
      ensurePlayerUnstuck(GameData.MAPS[player.mapId]);
    }
    if (typeof c.hp === 'number' && Number.isFinite(c.hp)) {
      if (!preserveLocalPosition || newLevel > prevLevel) {
        player.hp = Math.min(derivedStats.maxHp, Math.max(1, Math.round(c.hp)));
      } else {
        player.hp = Math.min(derivedStats.maxHp, Math.max(1, player.hp));
      }
    }
    if (newLevel > prevLevel) {
      player.hp = derivedStats.maxHp;
      player.mp = derivedStats.maxMp;
      SoundEngine.playLevelUp();
      triggerScreenFlash('rgba(250, 204, 21, 1)', 0.25);
      spawnBurstParticles(player.x, player.y, '#fde047', 24);
      addFloatingText(player.x, player.y - 0.3, `LEVEL UP! Lv.${newLevel}`, 'crit');
    }

    socialState.alignmentScore = player.alignment;
    socialState.alignmentTier = getAlignmentTier(player.alignment);
    if (rpcRes.alignment_detail) {
      socialState.pkCount = Math.max(0, Number(rpcRes.alignment_detail.pk_count || 0));
      socialState.lawfulKills = Math.max(0, Number(rpcRes.alignment_detail.lawful_kills || 0));
    }

    autoSaveTimer = 0;
    if (activeCharacterId) {
      PresenceManager.updateState(buildPresenceProfile());
    }
    callbacks.onInventoryChanged();
    callbacks.onHudUpdate();
    emitSocialStateEvent();
    return { ok: true, character: c };
  }

  async function refreshSocialState({ silent = true } = {}) {
    if (!player || socialSyncInFlight) return getSocialState();
    socialSyncInFlight = true;

    try {
      const prevActiveTradeId = lastTrackedActiveTradeId;
      const [alignRes, partyRes, tradeRes, mailRes, guildRes] = await Promise.allSettled([
        SocialService.getAlignment(),
        SocialService.getPartyState(),
        SocialService.getTradeState(),
        SocialService.listMails('inbox', 30),
        SocialService.getGuildState()
      ]);

      if (alignRes.status === 'fulfilled' && alignRes.value?.ok) {
        const sc = clampAlignment(alignRes.value.alignment_score);
        player.alignment = sc;
        socialState.alignmentScore = sc;
        socialState.alignmentTier = getAlignmentTier(sc);
        socialState.pkCount = Math.max(0, Number(alignRes.value.pk_count || 0));
        socialState.lawfulKills = Math.max(0, Number(alignRes.value.lawful_kills || 0));
      }

      if (partyRes.status === 'fulfilled' && partyRes.value?.ok) {
        socialState.party = partyRes.value.party || null;
        socialState.partyMembers = Array.isArray(partyRes.value.members) ? partyRes.value.members : [];
        socialState.partyInvites = Array.isArray(partyRes.value.invites) ? partyRes.value.invites : [];
      }

      if (tradeRes.status === 'fulfilled' && tradeRes.value?.ok) {
        const tr = tradeRes.value.trade || null;
        socialState.trade = tr;
        socialState.tradeInitiatorItems = Array.isArray(tradeRes.value.initiator_items)
          ? tradeRes.value.initiator_items
          : [];
        socialState.tradePartnerItems = Array.isArray(tradeRes.value.partner_items)
          ? tradeRes.value.partner_items
          : [];

        if (tr && tr.status === 'active') {
          lastTrackedActiveTradeId = tr.id;
        } else if (!tr && prevActiveTradeId) {
          lastTrackedActiveTradeId = null;
          const settledCheck = await SocialService.getTradeState(prevActiveTradeId).catch(() => null);
          if (settledCheck?.ok && settledCheck?.trade?.status === 'completed') {
            await reloadAuthoritativeCharacter({ preserveLocalPosition: true });
            log('🤝 1:1 거래가 최종 체결되어 크로니아와 인벤토리가 최신화되었습니다!', 'enchant-ok');
          }
        }
      }

      if (mailRes.status === 'fulfilled' && mailRes.value?.ok) {
        const inboxList = Array.isArray(mailRes.value.mails) ? mailRes.value.mails : [];
        socialState.unreadMailCount = inboxList.filter((m) => !m.is_read).length;
        socialState.unclaimedMailCount = inboxList.filter((m) => m.can_claim || (m.has_attachments && !m.claimed_at)).length;
      }

      if (guildRes.status === 'fulfilled' && guildRes.value?.ok) {
        socialState.guild = guildRes.value.guild || null;
        socialState.guildMyRole = guildRes.value.my_role || null;
        socialState.guildMembers = Array.isArray(guildRes.value.members) ? guildRes.value.members : [];
        socialState.guildWarehouseSummary = guildRes.value.warehouse_summary || null;
        socialState.publicGuilds = Array.isArray(guildRes.value.public_guilds)
          ? guildRes.value.public_guilds
          : [];
      }

      socialState.loaded = true;
      socialState.lastSyncedAt = Date.now();
    } catch (err) {
      if (!silent) {
        log(`⚠ 소셜 상태 동기화 중 오류가 발생했습니다: ${err?.message || '알 수 없는 오류'}`, 'warn');
      }
    } finally {
      socialSyncInFlight = false;
      callbacks.onHudUpdate();
      emitSocialStateEvent();
    }

    return getSocialState();
  }

  async function runSocialAssetMutation(
    actionFn,
    {
      flushBefore = false,
      reloadAfter = true,
      preserveLocalPosition = true,
      broadcastDomain = null,
      targetCharacterId = null
    } = {}
  ) {
    socialMutationLockCount += 1;
    emitSocialStateEvent();
    try {
      if (flushBefore && player && SessionManager.getToken()) {
        await saveCurrentCharacter(true, { force: true });
      }
      const res = await actionFn();
      if (res && (res.ok === true || res.settled === true)) {
        if (reloadAfter) {
          await reloadAuthoritativeCharacter({ preserveLocalPosition });
        }
        await refreshSocialState({ silent: true });
        if (broadcastDomain) {
          RealtimeClient.sendState({
            type: 'social_sync',
            domain: broadcastDomain,
            fromId: activeCharacterId,
            targetId: targetCharacterId || null,
            reloadChar: Boolean(reloadAfter),
            ts: Date.now()
          });
        }
      }
      return res;
    } finally {
      socialMutationLockCount = Math.max(0, socialMutationLockCount - 1);
      emitSocialStateEvent();
      callbacks.onHudUpdate();
    }
  }

  async function distributePartyKillExp(mobTpl) {
    if (!player || !mobTpl) return null;
    socialMutationLockCount += 1;
    try {
      const distRes = await SocialService.distributePartyExp({
        baseExp: mobTpl.exp,
        monsterId: mobTpl.id
      });
      if (distRes?.ok) {
        await reloadAuthoritativeCharacter({ preserveLocalPosition: true });
        const share = Number(distRes.exp_per_member || 0);
        log(
          `🤝 [파티 협동 ${distRes.member_count}인 · ${distRes.bonus_pct}%] ${mobTpl.name} 처치 경험치 +${share.toLocaleString()} EXP 분배!`,
          'exp'
        );
        RealtimeClient.sendState({
          type: 'social_sync',
          domain: 'party_exp',
          fromId: activeCharacterId,
          reloadChar: true,
          ts: Date.now()
        });
        return distRes;
      }
      grantExp(mobTpl.exp, mobTpl.name);
      return distRes;
    } finally {
      socialMutationLockCount = Math.max(0, socialMutationLockCount - 1);
    }
  }

  const PVP_REJECT_MESSAGES = {
    SELF_ATTACK_NOT_ALLOWED: '자기 자신은 공격할 수 없습니다.',
    SAFE_ZONE_PROTECTED: '안전지대 보호 — 마을 및 안전지대에서는 PvP 공격이 차단됩니다.',
    PVP_BEGINNER_PROTECTED: '초보자 보호 — Lv.5 이하 모험가는 PvP 교전이 차단됩니다.',
    FRIENDLY_FIRE_BLOCKED: '아군 공격 불가 — 동일 파티 또는 동일 결의단원은 공격할 수 없습니다.',
    ZONE_MISMATCH: '대상과 같은 필드 사냥터에 있을 때만 교전할 수 있습니다.',
    TARGET_ALREADY_DEAD: '대상이 이미 전투 불능 상태이거나 마을로 후송되었습니다.',
    ACTION_IN_FLIGHT: '이전 PvP 공격 요청을 처리 중입니다.'
  };
  const translatePvpRejectReason = (code) => PVP_REJECT_MESSAGES[code] || '대상을 공격할 수 없는 상태입니다.';

  function getOnlinePeers() {
    const myId = String(
      player?.id || activeCharacterId || SessionManager.getSession()?.characterId || StorageService.getSession()?.characterId || ''
    );
    const byId = new Map();
    const clsNames = { knight: '철갑기사', elf: '숲의 엘프', wizard: '흑마법사', dark: '그림자 암살자' };
    const myZone = player?.mapId || 'whisper_isle';
    const putPeer = (cidRaw, name, clsKey, lv, mapRaw, isOnline, x, y) => {
      const cid = String(cidRaw || '').trim();
      if (!cid || cid === myId || byId.has(cid)) return;
      const mapKey = normalizeMapId(mapRaw || myZone);
      const ck = clsKey || 'knight';
      byId.set(cid, {
        character_id: cid,
        name: name || '모험가',
        classId: ck,
        className: GameData.CLASSES[ck]?.name || clsNames[ck] || '철갑기사',
        level: Math.max(1, Number(lv || 1)),
        map: mapKey,
        mapName: GameData.MAPS[mapKey]?.name || mapKey,
        x,
        y,
        isOnline
      });
    };

    for (const p of PresenceManager.getOnlineList()) putPeer(p.character_id, p.name, p.classId, p.level, p.map, true, p.x, p.y);
    for (const pm of socialState.partyMembers) putPeer(pm.character_id, pm.name, pm.class_id, pm.level, myZone, false);
    for (const gm of socialState.guildMembers) putPeer(gm.character_id, gm.name, gm.class_id || gm.class, gm.level, myZone, false);

    const blockLabels = {
      SAFE_ZONE_PROTECTED: '안전지대 보호',
      PVP_BEGINNER_PROTECTED: '초보자 보호',
      FRIENDLY_FIRE_BLOCKED: '아군 공격 불가',
      ZONE_MISMATCH: '다른 지역'
    };

    return Array.from(byId.values()).map((peer) => {
      const sameParty = socialState.partyMembers.some((m) => String(m.character_id) === peer.character_id);
      const sameGuild = socialState.guildMembers.some((m) => String(m.character_id) === peer.character_id);
      const check = canEngagePvp({
        attacker: { id: myId || 'me', level: player?.level || 1, hp: player?.hp || 100 },
        target: { id: peer.character_id, level: peer.level, hp: 100 },
        attackerZone: myZone,
        targetZone: peer.isOnline ? peer.map : myZone,
        sameParty,
        sameGuild
      });
      const sameZone = !peer.isOnline || peer.map === myZone;
      const canPvp = check.allowed && sameZone;
      const reason = !check.allowed ? check.reason : !sameZone ? 'ZONE_MISMATCH' : null;
      return {
        ...peer,
        sameParty,
        sameGuild,
        canPvp,
        pvpBlockReason: reason,
        pvpBlockLabel: blockLabels[reason] || null
      };
    });
  }

  async function attackPlayerTarget(targetCharacterId, targetMeta = null) {
    if (!player) return { ok: false, code: 'NO_PLAYER', message: '접속 중인 캐릭터가 없습니다.' };
    const cleanTargetId = String(targetCharacterId || '').trim();
    if (!cleanTargetId) {
      return { ok: false, code: 'INVALID_TARGET', message: '공격할 대상 캐릭터를 선택해주세요.' };
    }

    const myId = String(
      player.id ||
        activeCharacterId ||
        SessionManager.getSession()?.characterId ||
        StorageService.getSession()?.characterId ||
        'me'
    );
    const peer = getOnlinePeers().find((p) => p.character_id === cleanTargetId) || targetMeta || null;
    const targetName = String(peer?.name || '상대 모험가');
    const myZone = player.mapId || 'whisper_isle';
    const targetZone = peer?.isOnline && peer?.map ? peer.map : (targetMeta?.zone || null);

    const sameParty = socialState.partyMembers.some(
      (m) => String(m.character_id) === cleanTargetId
    );
    const sameGuild = socialState.guildMembers.some(
      (m) => String(m.character_id) === cleanTargetId
    );

    const preCheck = canEngagePvp({
      attacker: { id: myId, level: player.level, hp: player.hp },
      target: {
        id: cleanTargetId,
        level: peer?.level ? Number(peer.level) : 40,
        hp: 100
      },
      attackerZone: myZone,
      targetZone: targetZone || myZone,
      sameParty,
      sameGuild
    });

    if (!preCheck.allowed) {
      const msg = translatePvpRejectReason(preCheck.reason);
      log(`🛡 [PvP 차단] ${msg}`, 'warn');
      return { ok: false, code: preCheck.reason, reason: preCheck.reason, message: msg };
    }

    const res = await runSocialAssetMutation(
      () =>
        SocialService.attackPlayer({
          targetCharacterId: cleanTargetId,
          attackerZone: myZone,
          targetZone
        }),
      {
        flushBefore: true,
        reloadAfter: false,
        preserveLocalPosition: true
      }
    );

    if (!res?.ok) {
      const code = res?.code || res?.reason || 'PVP_FAILED';
      const msg = translatePvpRejectReason(code);
      log(`🛡 [PvP 차단] ${msg}`, 'warn');
      return { ...res, ok: false, code, message: msg };
    }

    if (peer?.isOnline && Number.isFinite(Number(peer.x)) && Number.isFinite(Number(peer.y))) {
      spawnBurstParticles(Number(peer.x), Number(peer.y), res.killed ? '#ef4444' : '#fb923c', res.killed ? 24 : 12);
      addFloatingText(Number(peer.x), Number(peer.y), `-${res.damage}`, 'crit');
    }

    RealtimeClient.sendState({
      type: 'pvp_sync',
      attackerId: myId,
      attackerName: player.nickname,
      targetId: cleanTargetId,
      damage: res.damage,
      killed: Boolean(res.killed),
      expLost: Number(res.target_exp_lost || 0),
      loot: res.loot || null,
      ts: Date.now()
    });

    if (res.killed) {
      await reloadAuthoritativeCharacter({ preserveLocalPosition: true });
      await refreshSocialState({ silent: true });
      const tierKor = res.attacker_tier === 'lawful' ? '로우풀' : res.attacker_tier === 'chaotic' ? '카오틱' : '뉴트럴';
      const dNum = Number(res.attacker_alignment_delta || 0);
      log(`⚔ [PvP 처치] ${targetName} 제압! (${res.damage} 피해 · 성향 ${res.attacker_alignment_before} → ${res.attacker_alignment} [${tierKor}, ${dNum >= 0 ? `+${dNum}` : dNum}])`, dNum >= 0 ? 'enchant-ok' : 'warn');
      if (res.loot?.dropped) {
        if (res.loot.kind === 'item') {
          const tpl = GameData.EQUIP_TEMPLATES[res.loot.item_id] || GameData.CONSUMABLES[res.loot.item_id];
          const enh = Number(res.loot.enhance || 0) > 0 ? `+${res.loot.enhance} ` : '';
          const qty = Number(res.loot.qty || 1) > 1 ? ` x${res.loot.qty}` : '';
          log(`★ [카오틱 전리품] ${targetName}에게서 [${enh}${tpl?.name || res.loot.item_id}${qty}] 노획!`, 'legend');
        } else if (res.loot.kind === 'currency') {
          log(`💰 [카오틱 전리품] ${targetName}에게서 ${Number(res.loot.cur_amount || 0).toLocaleString()} 크로니아 노획!`, 'drop');
        }
      }
      return { ...res, message: `${targetName} 처치! (${res.damage} 피해, 성향 ${res.attacker_alignment_before} → ${res.attacker_alignment})` };
    }
    log(`⚔ [PvP 타격] ${targetName}에게 ${res.damage} 피해! (HP ${res.target_hp_after}/${res.target_max_hp})`, 'info');
    return { ...res, message: `${targetName}에게 ${res.damage} 피해! (HP ${res.target_hp_after}/${res.target_max_hp})` };
  }

  // ==========================================================================
  // 2.5D 쿼터뷰 월드 렌더링 (타일 -> 바닥 이펙트 -> Y좌표 깊이정렬 객체 -> 조명/파티클)
  // ==========================================================================
  function renderWorld() {
    const W = canvas.width;
    const H = canvas.height;
    const map = GameData.MAPS[player.mapId];

    // 배경 심연색 클리어
    ctx.fillStyle = '#090b08';
    ctx.fillRect(0, 0, W, H);
    ctx.imageSmoothingEnabled = false;

    // 1. 화면 가시 영역 내 아이소메트릭 바닥 타일 렌더링
    for (let ty = 0; ty < map.size; ty++) {
      for (let tx = 0; tx < map.size; tx++) {
        const { sx, sy } = worldToScreen(tx + 0.5, ty + 0.5);
        if (sx < -TILE_W || sx > W + TILE_W || sy < -TILE_H || sy > H + TILE_H) continue;
        const tileImg = SpriteBank.getTileSprite(map.tiles[ty][tx], tx, ty);
        ctx.drawImage(tileImg, Math.round(sx - TILE_W * 0.5), Math.round(sy - TILE_H * 0.5), TILE_W, TILE_H);
      }
    }

    // 2. 바닥 마커, 포탈 마법진, 타겟 링, 스킬 폭발 범위 렌더링
    renderGroundIndicators(map);

    // 3. Y좌표 기준 깊이 정렬 (Depth Sorting / Z-index) 큐 구성
    const renderList = [];

    // 3-1) 맵 오브젝트 (나무, 건물, 바위, 묘비, 횃불)
    map.props.forEach((p, idx) => {
      const pos = worldToScreen(p.x, p.y);
      if (pos.sx < -220 || pos.sx > W + 220 || pos.sy < -220 || pos.sy > H + 260) return;
      renderList.push({
        depthY: pos.iy,
        draw: () => drawMapProp(p, pos.sx, pos.sy, idx)
      });
    });

    // 3-2) 포탈 기둥
    map.portals.forEach((portal) => {
      const pos = worldToScreen(portal.x, portal.y);
      renderList.push({
        depthY: pos.iy,
        draw: () => drawPortalColumn(portal, pos.sx, pos.sy)
      });
    });

    // 3-3) 바닥 드롭 아이템
    groundDrops.forEach((drop) => {
      const pos = worldToScreen(drop.x, drop.y);
      renderList.push({
        depthY: pos.iy - 1,
        draw: () => drawGroundDrop(drop, pos.sx, pos.sy)
      });
    });

    // 3-4) 마을 NPC
    map.npcs.forEach((npc) => {
      const pos = worldToScreen(npc.x, npc.y);
      renderList.push({
        depthY: pos.iy,
        draw: () => drawNpcEntity(npc, pos.sx, pos.sy)
      });
    });

    // 3-5) 몬스터 및 필드 보스
    monsters.forEach((mob) => {
      if (mob.hp <= 0) return;
      const pos = worldToScreen(mob.x, mob.y);
      if (pos.sx < -180 || pos.sx > W + 180 || pos.sy < -180 || pos.sy > H + 180) return;
      renderList.push({
        depthY: pos.iy,
        draw: () => drawMonsterEntity(mob, pos.sx, pos.sy)
      });
    });

    // 3-6) 동일 맵 원격 플레이어 캐릭터 (120ms 보간 + Y-깊이정렬)
    renderList.push(...RemotePlayers.collectRenderables(player.mapId, worldToScreen, ctx, Date.now()));

    // 3-7) 내 플레이어 캐릭터
    const playerPos = worldToScreen(player.x, player.y);
    renderList.push({
      depthY: playerPos.iy,
      draw: () => drawPlayerEntity(playerPos.sx, playerPos.sy)
    });

    // 핵심: 바닥 발끝 Y좌표 오름차순 정렬 -> 나무 뒤로 가면 나무가 나중에 그려져 자연스럽게 가려짐!
    renderList.sort((a, b) => a.depthY - b.depthY);
    for (let i = 0; i < renderList.length; i++) {
      renderList[i].draw();
    }

    // 4. 투사체(화살, 마법탄) & 유성 낙하 이펙트
    renderProjectilesAndMeteors();

    // 5. 횃불 온기 조명 & 다크 판타지 야간 비네팅 연출
    renderTorchLightingAndVignette(map);

    // 6. 타격 파티클 & 데미지 숫자 팝업
    renderParticlesAndDamagePopups();

    // 7. 화면 플래시 효과 (강화 성공 금빛 / 증발 푸른빛 / 보스 등장 붉은빛)
    if (camera.flashAlpha > 0 && camera.flashColor) {
      ctx.save();
      ctx.globalAlpha = camera.flashAlpha;
      ctx.fillStyle = camera.flashColor;
      ctx.fillRect(0, 0, W, H);
      ctx.restore();
    }
  }

  function drawShadowEllipse(sx, sy, rx, ry, alpha = 0.46) {
    ctx.save();
    ctx.fillStyle = `rgba(0, 0, 0, ${alpha})`;
    ctx.beginPath();
    ctx.ellipse(sx + 3, sy + 2, rx, ry, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  function renderGroundIndicators(map) {
    // 클릭 이동 초록색 마커 & 스킬 바닥 이펙트
    groundEffects.forEach((ef) => {
      const { sx, sy } = worldToScreen(ef.x, ef.y);
      const t = 1 - ef.life / ef.maxLife;
      ctx.save();

      if (ef.type === 'move_marker') {
        // 클래식 초록색 바닥 이동 마커
        const pulseR = 16 - t * 6;
        ctx.strokeStyle = `rgba(74, 222, 128, ${1 - t * 0.7})`;
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.ellipse(sx, sy, pulseR, pulseR * 0.5, 0, 0, Math.PI * 2);
        ctx.stroke();

        // 중앙 초록 화살촉 점
        ctx.fillStyle = `rgba(134, 239, 172, ${1 - t * 0.6})`;
        ctx.beginPath();
        ctx.moveTo(sx, sy + 1);
        ctx.lineTo(sx - 5, sy - 9 + t * 4);
        ctx.lineTo(sx + 5, sy - 9 + t * 4);
        ctx.closePath();
        ctx.fill();
      } else if (ef.type === 'mini_fireball_burst') {
        // 마법사 평타 3x3 미니 파이어볼 컴팩트 폭발 연출 (유성 낙하보다 작고 간결)
        const half = Number(ef.radius || WIZARD_BASIC_SPLASH_HALF_TILES) * (0.55 + t * 0.45);
        const cTop = worldToScreen(ef.x - half, ef.y - half);
        const cRight = worldToScreen(ef.x + half, ef.y - half);
        const cBottom = worldToScreen(ef.x + half, ef.y + half);
        const cLeft = worldToScreen(ef.x - half, ef.y + half);
        const fade = Math.max(0, 1 - t);

        ctx.fillStyle = `rgba(249, 115, 22, ${0.22 * fade})`;
        ctx.strokeStyle = `rgba(253, 224, 71, ${0.78 * fade})`;
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.moveTo(cTop.sx, cTop.sy);
        ctx.lineTo(cRight.sx, cRight.sy);
        ctx.lineTo(cBottom.sx, cBottom.sy);
        ctx.lineTo(cLeft.sx, cLeft.sy);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();

        const coreR = Math.max(4, 15 * (0.45 + t * 0.55));
        const glow = ctx.createRadialGradient(sx, sy - 8, 1, sx, sy - 8, coreR);
        glow.addColorStop(0, `rgba(254, 240, 138, ${0.75 * fade})`);
        glow.addColorStop(0.55, `rgba(234, 88, 12, ${0.42 * fade})`);
        glow.addColorStop(1, 'rgba(234, 88, 12, 0)');
        ctx.fillStyle = glow;
        ctx.beginPath();
        ctx.arc(sx, sy - 8, coreR, 0, Math.PI * 2);
        ctx.fill();
      } else if (ef.type === 'meteor_ring' || ef.type === 'stun_wave') {
        const pxR = ef.radius * (TILE_W * 0.5) * (0.4 + t * 0.65);
        ctx.strokeStyle = ef.type === 'stun_wave' ? '#fde047' : (ef.color || '#f97316');
        ctx.globalAlpha = 1 - t;
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.ellipse(sx, sy, pxR, pxR * 0.5, 0, 0, Math.PI * 2);
        ctx.stroke();
      } else if (ef.type === 'cross_slash') {
        ctx.strokeStyle = `rgba(248, 113, 113, ${1 - t})`;
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(sx - 24, sy - 42);
        ctx.lineTo(sx + 24, sy - 6);
        ctx.moveTo(sx + 24, sy - 42);
        ctx.lineTo(sx - 24, sy - 6);
        ctx.stroke();
      }
      ctx.restore();
    });

    // 현재 이동 목표점이 유지 중일 때 잔잔한 초록 링 유지
    if (actorState.moveTarget) {
      const { sx, sy } = worldToScreen(actorState.moveTarget.x, actorState.moveTarget.y);
      const pulse = 12 + Math.sin(worldTime * 8) * 2.5;
      ctx.save();
      ctx.strokeStyle = 'rgba(34, 197, 94, 0.85)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.ellipse(sx, sy, pulse, pulse * 0.5, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // 타겟 몬스터 발밑 붉은 타겟 링
    if (actorState.targetMonster && actorState.targetMonster.hp > 0) {
      const m = actorState.targetMonster;
      const { sx, sy } = worldToScreen(m.x, m.y);
      const r = m.tpl.isBoss ? 34 : 22;
      ctx.save();
      ctx.strokeStyle = m.tpl.isBoss ? '#facc15' : '#ef4444';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.ellipse(sx, sy, r, r * 0.5, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
  }

  function drawMapProp(p, sx, sy, idx) {
    if (p.type === 'torch') {
      drawShadowEllipse(sx, sy, 10, 5, 0.4);
      const frames = SpriteBank.getPropSprite('torch');
      const fIdx = Math.abs(Math.floor(worldTime * 9 + idx)) % frames.length;
      const img = frames[fIdx];
      const w = img.width * 2;
      const h = img.height * 2;
      ctx.drawImage(img, Math.round(sx - w * 0.5), Math.round(sy - h + 6), w, h);
      return;
    }

    const spr = SpriteBank.getPropSprite(p.type);
    if (!spr) return;
    const w = spr.canvas.width * spr.scale;
    const h = spr.canvas.height * spr.scale;
    const shadowRx = p.type.startsWith('building_') ? 72 : p.type.startsWith('tree_') ? 34 : 20;
    drawShadowEllipse(sx, sy, shadowRx, shadowRx * 0.46, 0.48);

    // 플레이어가 거대 나무/건물 바로 뒤에 가려졌을 때 나무를 살짝(86% 불투명도) 투과시켜 입체감과 가시성을 동시에 확보!
    const playerBehind =
      (p.type.startsWith('tree_') || p.type.startsWith('building_')) &&
      (player.x + player.y) < (p.x + p.y) &&
      Math.hypot(player.x - p.x, player.y - p.y) < (p.type.startsWith('building_') ? 3.2 : 2.1);

    ctx.save();
    if (playerBehind) ctx.globalAlpha = 0.84;
    ctx.drawImage(
      spr.canvas,
      Math.round(sx - w * 0.5),
      Math.round(sy - spr.anchorY * spr.scale),
      Math.round(w),
      Math.round(h)
    );
    ctx.restore();

    if (p.label) {
      drawNameTag(sx, sy - h + 14, p.label, '#d6c39d', null);
    }
  }

  function drawPortalColumn(portal, sx, sy) {
    const pulse = Math.sin(worldTime * 4) * 3;
    ctx.save();
    // 회전 마법진 타원
    ctx.strokeStyle = '#60a5fa';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.ellipse(sx, sy, 28 + pulse, 14 + pulse * 0.5, 0, 0, Math.PI * 2);
    ctx.stroke();

    // 푸른 빛기둥
    const grad = ctx.createLinearGradient(sx, sy, sx, sy - 76);
    grad.addColorStop(0, 'rgba(59, 130, 246, 0.52)');
    grad.addColorStop(0.5, 'rgba(168, 85, 247, 0.26)');
    grad.addColorStop(1, 'rgba(59, 130, 246, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(sx - 22, sy - 76, 44, 76);
    ctx.restore();

    drawNameTag(sx, sy - 72, `🌀 ${portal.name}`, '#93c5fd', portal.subLabel);
  }

  function drawGroundDrop(drop, sx, sy) {
    const bob = Math.sin(worldTime * 5 + drop.age * 2) * 3;
    drawShadowEllipse(sx, sy, 11, 5, 0.45);

    // 희귀/영웅/전설 드롭 기둥 광선!
    if (drop.rarity === 'legend' || drop.rarity === 'hero' || drop.rarity === 'rare') {
      ctx.save();
      const beamCol =
        drop.rarity === 'legend' ? 'rgba(250, 204, 21, 0.45)' :
        drop.rarity === 'hero' ? 'rgba(192, 132, 252, 0.35)' :
        'rgba(96, 165, 250, 0.28)';
      const beamH = drop.rarity === 'legend' ? 74 : 44;
      const grad = ctx.createLinearGradient(sx, sy, sx, sy - beamH);
      grad.addColorStop(0, beamCol);
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = grad;
      ctx.fillRect(sx - 10, sy - beamH, 20, beamH);
      ctx.restore();
    }

    const icon = SpriteBank.getIconCanvas(drop.iconType);
    ctx.drawImage(icon, Math.round(sx - 13), Math.round(sy - 24 + bob), 26, 26);

    const nameColor =
      drop.rarity === 'legend' ? '#fbbf24' :
      drop.rarity === 'hero' ? '#d8b4fe' :
      drop.rarity === 'rare' ? '#93c5fd' :
      drop.kind === 'gold' ? '#fde047' : '#e5e7eb';
    drawNameTag(sx, sy - 28 + bob, drop.name, nameColor, null, true);
  }

  function drawNpcEntity(npc, sx, sy) {
    drawShadowEllipse(sx, sy, 17, 8, 0.48);
    const spr = SpriteBank.getActorSprite(npc.spriteId);
    const frameIdx = Math.abs(Math.floor(worldTime * 2)) % spr.frames.idle.length;
    const img = spr.frames.idle[frameIdx];
    const w = spr.w * spr.scale;
    const h = spr.h * spr.scale;

    ctx.drawImage(img, Math.round(sx - w * 0.5), Math.round(sy - h + 10), Math.round(w), Math.round(h));
    drawNameTag(sx, sy - h + 6, npc.name, '#4ade80', npc.roleTitle);
  }

  function drawMonsterEntity(mob, sx, sy) {
    const spr = SpriteBank.getActorSprite(mob.tpl?.sprite || mob.monsterId);
    const frames = spr.frames[mob.pose] || spr.frames.idle;
    const speed = mob.pose === 'walk' ? 7 : mob.pose === 'attack' ? 10 : 2.5;
    const fIdx = Math.abs(Math.floor(mob.animTimer * speed)) % frames.length;
    const img = frames[fIdx];

    const w = spr.w * spr.scale;
    const h = spr.h * spr.scale;
    drawShadowEllipse(sx, sy, mob.tpl.isBoss ? 28 : 18, mob.tpl.isBoss ? 13 : 8.5, 0.5);

    // 보스 오라
    if (mob.tpl.isBoss) {
      ctx.save();
      const grad = ctx.createRadialGradient(sx, sy - 34, 6, sx, sy - 34, 58);
      grad.addColorStop(0, 'rgba(239, 68, 68, 0.32)');
      grad.addColorStop(1, 'rgba(239, 68, 68, 0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(sx, sy - 34, 58, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    ctx.save();
    ctx.translate(Math.round(sx), Math.round(sy + 10));
    if (mob.facing < 0) ctx.scale(-1, 1);
    ctx.drawImage(img, Math.round(-w * 0.5), Math.round(-h), Math.round(w), Math.round(h));

    // 몹 피격 시 하얀색 플래시 실루엣 오버레이!
    if (mob.hitFlashTimer > 0) {
      const whiteImg = spr.white[mob.pose]?.[fIdx] || spr.white.idle[0];
      ctx.globalAlpha = 0.88;
      ctx.drawImage(whiteImg, Math.round(-w * 0.5), Math.round(-h), Math.round(w), Math.round(h));
    }
    ctx.restore();

    // 스턴(기절) 시 머리 위 회전하는 노란 별 이펙트
    if (mob.stunTimer > 0) {
      for (let s = 0; s < 3; s++) {
        const ang = worldTime * 7 + (s * Math.PI * 2) / 3;
        const starX = sx + Math.cos(ang) * 16;
        const starY = sy - h + 6 + Math.sin(ang) * 5;
        ctx.fillStyle = '#fde047';
        ctx.fillRect(Math.round(starX - 2), Math.round(starY - 2), 5, 5);
      }
    }

    // 머리 위 미니 HP 바 & 이름
    const hpRatio = Math.max(0, mob.hp / mob.maxHp);
    const barW = mob.tpl.isBoss ? 72 : 42;
    const barY = sy - h + (mob.tpl.isBoss ? 0 : 8);
    if (mob.hp < mob.maxHp || mob.tpl.isBoss || actorState.targetMonster === mob) {
      ctx.fillStyle = 'rgba(0,0,0,0.8)';
      ctx.fillRect(Math.round(sx - barW * 0.5 - 1), Math.round(barY - 1), barW + 2, 6);
      ctx.fillStyle = mob.tpl.isBoss ? '#f59e0b' : '#ef4444';
      ctx.fillRect(Math.round(sx - barW * 0.5), Math.round(barY), Math.round(barW * hpRatio), 4);
    }

    const mobLabel = mob.tpl.isBoss
      ? `☠ ${mob.tpl.name} (보스)`
      : mob.isSummonedMinion
        ? `[소환] Lv.${mob.tpl.level} ${mob.tpl.name}`
        : `Lv.${mob.tpl.level} ${mob.tpl.name}`;
    const mobColor = mob.tpl.isBoss
      ? '#fbbf24'
      : mob.isSummonedMinion
        ? '#d8b4fe'
        : '#fca5a5';

    drawNameTag(
      sx,
      barY - 6,
      mobLabel,
      mobColor,
      null,
      !mob.tpl.isBoss
    );
  }

  function drawPlayerEntity(sx, sy) {
    // 변신 중이면 변신 외형 스프라이트 사용!
    let spriteKey = player.classId;
    if (player.polymorph?.activeId && player.polymorph.remainSec > 0) {
      spriteKey = `poly_${player.polymorph.activeId}`;
    }

    const spr = SpriteBank.getActorSprite(spriteKey);
    const frames = spr.frames[actorState.pose] || spr.frames.idle;
    const animSpd =
      actorState.pose === 'attack'
        ? 11 * derivedStats.atkSpeedMult
        : actorState.pose === 'walk'
        ? 8.5 * derivedStats.moveSpeedMult
        : 2.5;
    const fIdx = Math.abs(Math.floor(actorState.animTimer * animSpd)) % frames.length;
    const img = frames[fIdx];

    const w = spr.w * spr.scale;
    const h = spr.h * spr.scale;

    drawShadowEllipse(sx, sy, 18, 8.5, 0.52);

    // 발밑 플레이어 가속/고강화 오라
    if (player.buffs.hasteRemainSec > 0) {
      ctx.save();
      ctx.strokeStyle = 'rgba(74, 222, 128, 0.45)';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.ellipse(sx, sy, 20, 10, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // +7 이상 무기 강화 성공 시 무기 주변 찬란한 발광 오라 & 스파크!
    const wpEnchant = derivedStats.weaponEnchant || 0;
    if (wpEnchant >= 7) {
      const auraCol =
        wpEnchant >= 10 ? 'rgba(216, 180, 254, 0.45)' :
        wpEnchant === 9 ? 'rgba(250, 204, 21, 0.44)' :
        wpEnchant === 8 ? 'rgba(248, 113, 113, 0.40)' :
        'rgba(125, 211, 252, 0.38)';
      const wepX = sx + actorState.facing * 18;
      const wepY = sy - 38;
      ctx.save();
      const grad = ctx.createRadialGradient(wepX, wepY, 3, wepX, wepY, 26 + Math.sin(worldTime * 10) * 4);
      grad.addColorStop(0, '#ffffff');
      grad.addColorStop(0.35, auraCol);
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(wepX, wepY, 30, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    ctx.save();
    ctx.translate(Math.round(sx), Math.round(sy + 10));
    if (actorState.facing < 0) ctx.scale(-1, 1);
    ctx.drawImage(img, Math.round(-w * 0.5), Math.round(-h), Math.round(w), Math.round(h));
    if (actorState.hitFlashTimer > 0) {
      const whiteImg = spr.white[actorState.pose]?.[fIdx] || spr.white.idle[0];
      ctx.globalAlpha = 0.7;
      ctx.drawImage(whiteImg, Math.round(-w * 0.5), Math.round(-h), Math.round(w), Math.round(h));
    }
    ctx.restore();

    // 캐릭터 머리 위 이름 (로우풀: 푸른빛, 뉴트럴: 흰빛, 카오틱: 붉은빛)
    const alignVal = player.alignment ?? 500;
    const nameCol = alignVal >= 600 ? '#93c5fd' : alignVal < 400 ? '#f87171' : '#f8fafc';
    const titlePrefix = wpEnchant >= 7 ? `[+${wpEnchant}] ` : '';
    drawNameTag(sx, sy - h + 4, `${titlePrefix}${player.nickname}`, nameCol, null);
  }

  function drawNameTag(sx, sy, text, color, subText = null, compact = false) {
    ctx.save();
    ctx.font = compact ? 'bold 11px "Malgun Gothic", sans-serif' : 'bold 12px "Malgun Gothic", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillStyle = 'rgba(0, 0, 0, 0.85)';
    ctx.fillText(text, Math.round(sx + 1), Math.round(sy + 1));
    ctx.fillStyle = color;
    ctx.fillText(text, Math.round(sx), Math.round(sy));

    if (subText) {
      ctx.font = 'bold 10px "Malgun Gothic", sans-serif';
      ctx.fillStyle = '#000';
      ctx.fillText(subText, Math.round(sx + 1), Math.round(sy - 13));
      ctx.fillStyle = '#fde047';
      ctx.fillText(subText, Math.round(sx), Math.round(sy - 14));
    }
    ctx.restore();
  }

  function renderProjectilesAndMeteors() {
    // 비행 투사체 (화살 / 마법탄)
    projectiles.forEach((p) => {
      const { sx, sy } = worldToScreen(p.x, p.y);
      const py = sy - 24;
      ctx.save();
      if (p.kind === 'arrow' || p.kind === 'triple_arrow' || p.kind === 'bone_arrow') {
        const targetPos = p.fromPlayer && p.target
          ? worldToScreen(p.target.x, p.target.y)
          : worldToScreen(player.x, player.y);
        const ang = Math.atan2((targetPos.sy - 24) - py, targetPos.sx - sx);
        ctx.translate(sx, py);
        ctx.rotate(ang);
        ctx.fillStyle = p.color;
        ctx.fillRect(-10, -1.5, 20, 3);
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(8, -2.5, 4, 5);
      } else if (p.kind === 'mini_fireball') {
        // 마법사 기본공격 미니 파이어볼 (작은 화염구 + 짧은 잔광 꼬리)
        const targetPos = worldToScreen(
          p.target && p.target.hp > 0 ? p.target.x : (p.targetX ?? p.x),
          p.target && p.target.hp > 0 ? p.target.y : (p.targetY ?? p.y)
        );
        const ang = Math.atan2((targetPos.sy - 24) - py, targetPos.sx - sx);
        ctx.translate(sx, py);
        ctx.rotate(ang);
        ctx.strokeStyle = 'rgba(249, 115, 22, 0.55)';
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.moveTo(-10, 0);
        ctx.lineTo(0, 0);
        ctx.stroke();
        const fGrad = ctx.createRadialGradient(0, 0, 1, 0, 0, 7.5);
        fGrad.addColorStop(0, '#fef9c3');
        fGrad.addColorStop(0.45, '#f97316');
        fGrad.addColorStop(1, 'rgba(234, 88, 12, 0)');
        ctx.fillStyle = fGrad;
        ctx.beginPath();
        ctx.arc(0, 0, 7.5, 0, Math.PI * 2);
        ctx.fill();
      } else {
        // 흑마법 탄환
        const grad = ctx.createRadialGradient(sx, py, 2, sx, py, 11);
        grad.addColorStop(0, '#ffffff');
        grad.addColorStop(0.45, p.color);
        grad.addColorStop(1, 'rgba(168, 85, 247, 0)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(sx, py, 11, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    });

    // 하늘에서 떨어지는 유성 낙하 연출!
    groundEffects.forEach((ef) => {
      if (ef.type !== 'meteor_fall') return;
      const { sx, sy } = worldToScreen(ef.x, ef.y);
      const progress = 1 - ef.life / ef.maxLife;
      const mx = sx + (1 - progress) * 140;
      const my = sy - (1 - progress) * 260;

      ctx.save();
      // 낙하 궤적 화염 꼬리
      ctx.strokeStyle = 'rgba(249, 115, 22, 0.75)';
      ctx.lineWidth = 14;
      ctx.beginPath();
      ctx.moveTo(mx, my);
      ctx.lineTo(mx + 45, my - 85);
      ctx.stroke();

      // 유성 핵
      ctx.fillStyle = '#ea580c';
      ctx.beginPath();
      ctx.arc(mx, my, 18, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#fef08a';
      ctx.beginPath();
      ctx.arc(mx, my, 10, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    });
  }

  function renderTorchLightingAndVignette(map) {
    const W = canvas.width;
    const H = canvas.height;

    // 1. 각 횃불의 일렁이는 주황빛 광원 연출
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    map.props.forEach((p, idx) => {
      if (p.type !== 'torch') return;
      const { sx, sy } = worldToScreen(p.x, p.y);
      if (sx < -200 || sx > W + 200 || sy < -200 || sy > H + 200) return;

      const flicker = 115 + Math.sin(worldTime * 11 + idx * 1.7) * 12;
      const grad = ctx.createRadialGradient(sx, sy - 26, 6, sx, sy - 16, flicker);
      grad.addColorStop(0, 'rgba(255, 168, 52, 0.24)');
      grad.addColorStop(0.5, 'rgba(234, 88, 12, 0.09)');
      grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(sx, sy - 16, flicker, 0, Math.PI * 2);
      ctx.fill();
    });
    ctx.restore();

    // 2. 클래식 중세 다크 판타지 주변부 어두운 비네팅 (잿빛 숲에서 더 묵직한 어둠)
    ctx.save();
    const outerR = Math.max(W, H) * 0.72;
    const innerR = Math.min(W, H) * (map.isSafeZone ? 0.34 : 0.26);
    const vig = ctx.createRadialGradient(W * 0.5, H * 0.5, innerR, W * 0.5, H * 0.5, outerR);
    vig.addColorStop(0, 'rgba(0, 0, 0, 0)');
    vig.addColorStop(1, map.isSafeZone ? 'rgba(6, 5, 4, 0.52)' : 'rgba(5, 7, 5, 0.68)');
    ctx.fillStyle = vig;
    ctx.fillRect(0, 0, W, H);
    ctx.restore();
  }

  function renderParticlesAndDamagePopups() {
    // 도트 파편 파티클
    particles.forEach((pt) => {
      const { sx, sy } = worldToScreen(pt.wx, pt.wy);
      ctx.save();
      ctx.globalAlpha = Math.max(0, 1 - pt.age / pt.life);
      ctx.fillStyle = pt.color;
      ctx.fillRect(Math.round(sx + pt.ox), Math.round(sy + pt.oy), pt.size, pt.size);
      ctx.restore();
    });

    // 타격 데미지 숫자 팝업 (일반 흰색 / 크리티컬 노란색 큰 폰트 / MISS 회색)
    floatingTexts.forEach((ft) => {
      const { sx, sy } = worldToScreen(ft.wx, ft.wy);
      const t = ft.age / ft.life;
      const liftY = sy - 54 - t * 36;
      const pxX = sx + ft.driftX * t;

      ctx.save();
      ctx.globalAlpha = t > 0.7 ? Math.max(0, (1 - t) / 0.3) : 1;
      ctx.textAlign = 'center';

      let fontSize = 15;
      let color = '#ffffff';
      if (ft.style === 'crit') {
        const popScale = t < 0.18 ? 1 + (0.18 - t) * 2.2 : 1;
        fontSize = Math.round(23 * popScale);
        color = '#fde047';
      } else if (ft.style === 'miss') {
        fontSize = 13;
        color = '#9ca3af';
      } else if (ft.style === 'heal') {
        fontSize = 16;
        color = '#4ade80';
      } else if (ft.style === 'player_hit') {
        fontSize = 15;
        color = '#f87171';
      }

      ctx.font = `900 ${fontSize}px "Malgun Gothic", sans-serif`;
      ctx.lineWidth = 3.5;
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.92)';
      ctx.strokeText(ft.text, Math.round(pxX), Math.round(liftY));
      ctx.fillStyle = color;
      ctx.fillText(ft.text, Math.round(pxX), Math.round(liftY));
      ctx.restore();
    });
  }

  // ==========================================================================
  // 우상단 미니맵 렌더링 (안전지대/사냥터/몬스터/NPC/포탈/보스 점 표시)
  // ==========================================================================
  function renderMinimap() {
    if (!minimapCtx || !player) return;
    const map = GameData.MAPS[player.mapId];
    const W = minimapCanvas.width;
    const H = minimapCanvas.height;

    minimapCtx.fillStyle = map.isSafeZone ? '#111613' : '#0d130d';
    minimapCtx.fillRect(0, 0, W, H);

    const scaleX = W / map.size;
    const scaleY = H / map.size;

    // 지형 타일 간략 표시
    for (let y = 0; y < map.size; y += 1) {
      for (let x = 0; x < map.size; x += 1) {
        const code = map.tiles[y][x];
        if (code === 1) minimapCtx.fillStyle = '#3f4448';
        else if (code === 2) minimapCtx.fillStyle = '#3b2e21';
        else if (code === 3) minimapCtx.fillStyle = '#451f2b';
        else continue;
        minimapCtx.fillRect(x * scaleX, y * scaleY, Math.ceil(scaleX), Math.ceil(scaleY));
      }
    }

    // 포탈 (보라색 점)
    map.portals.forEach((pt) => {
      minimapCtx.fillStyle = '#c084fc';
      minimapCtx.beginPath();
      minimapCtx.arc(pt.x * scaleX, pt.y * scaleY, 4, 0, Math.PI * 2);
      minimapCtx.fill();
    });

    // NPC (하늘색 점)
    map.npcs.forEach((npc) => {
      minimapCtx.fillStyle = '#38bdf8';
      minimapCtx.fillRect(npc.x * scaleX - 2, npc.y * scaleY - 2, 4, 4);
    });

    // 몬스터 (붉은 점) & 필드 보스 '잿불왕 무덤군주' (크게 깜빡이는 황금 점)
    monsters.forEach((m) => {
      if (m.hp <= 0) return;
      if (m.tpl.isBoss) {
        const r = 4.5 + Math.sin(worldTime * 8) * 1.5;
        minimapCtx.fillStyle = '#facc15';
        minimapCtx.beginPath();
        minimapCtx.arc(m.x * scaleX, m.y * scaleY, r, 0, Math.PI * 2);
        minimapCtx.fill();
        minimapCtx.strokeStyle = '#ef4444';
        minimapCtx.lineWidth = 1.5;
        minimapCtx.stroke();
      } else {
        minimapCtx.fillStyle = '#ef4444';
        minimapCtx.fillRect(m.x * scaleX - 1.5, m.y * scaleY - 1.5, 3, 3);
      }
    });

    // 동일 맵 원격 아군 위치 (에메랄드 점)
    RemotePlayers.drawMinimapDots(minimapCtx, player.mapId, scaleX, scaleY, Date.now());

    // 플레이어 위치 (밝은 흰색 점 + 테두리)
    minimapCtx.fillStyle = '#ffffff';
    minimapCtx.beginPath();
    minimapCtx.arc(player.x * scaleX, player.y * scaleY, 3.5, 0, Math.PI * 2);
    minimapCtx.fill();
  }

  function getNetMetrics() {
    const mapId = player?.mapId || '';
    return {
      ...RealtimeClient.getMetrics(),
      onlineCount: Math.max(1, PresenceManager.getOnlineCount()),
      remoteTotalCount: RemotePlayers.getCount(),
      remoteOnMapCount: RemotePlayers.getVisibleCount(mapId),
      activeMonsterCount: monsters.filter((m) => m.hp > 0).length,
      fps: currentFps
    };
  }

  // 외부 UI 조회용 상태 스냅샷 반환
  function getState() {
    const mapId = player?.mapId || '';
    return {
      session,
      player,
      derivedStats,
      actorState,
      monsters,
      activeMonsterCount: monsters.filter((m) => m.hp > 0).length,
      forestBossKillGauge,
      bossAlive: monsters.some((m) => m.tpl.isBoss),
      onlineCount: Math.max(1, PresenceManager.getOnlineCount()),
      remoteOnMapCount: RemotePlayers.getVisibleCount(mapId),
      legendaryCooldown: getLiveLegendaryCooldown(),
      social: getSocialState()
    };
  }

  const publicApi = {
    setCallbacks,
    startSession,
    disconnectMultiplayer,
    getNetMetrics,
    getGroundDropCount,
    getLegendaryCooldownState: getLiveLegendaryCooldown,
    refreshLegendaryCooldown,
    tryClaimLegendaryDrop,
    getSocialState,
    refreshSocialState,
    reloadAuthoritativeCharacter,
    runSocialAssetMutation,
    getOnlinePeers,
    attackPlayerTarget,
    applyDamageToPlayer,
    recalcStats,
    getState,
    useQuickslot,
    useConsumableItem,
    usePrimarySkill,
    useSecondarySkill,
    performEnchant,
    equipItemFromBag,
    unequipSlot,
    applyPolymorph,
    pickupNearestOrInteract,
    toggleAutoHunt,
    saveCurrentCharacter,
    enterMap,
    ensurePlayerUnstuck,
    resetMovementInputs,
    log
  };

  if (typeof window !== 'undefined') {
    window.GameEngine = publicApi;
  }

  return publicApi;
})();
