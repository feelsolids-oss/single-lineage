/* ==========================================================================
   input.js - 키보드·마우스·터치(모바일 대응) 입력 바인딩/해제 및 액션 디스패처
   - 캔버스 포인터 타겟팅(몬스터/NPC/포탈/드롭/바닥 클릭 이동), WASD/단축키 처리
   ========================================================================== */

import { GameData } from '../data/gameData.js';
import { SoundEngine } from '../audio/soundEngine.js';
import { PowerSaveManager } from '../core/powerSave.js';
import { shouldBlockInGameHotkey } from '../core/shopPurchase.js';
import { mapClientPointerToCanvas } from './viewportCamera.js';

export function createInputDomain(ctx = {}) {
  const state = ctx.state || {};
  const actions = ctx.actions || {};

  if (!state.keysHeld) state.keysHeld = {};

  let boundCleanups = [];

  function resetMovementInputs({ clearTargets = true } = {}) {
    Object.keys(state.keysHeld).forEach((k) => {
      state.keysHeld[k] = false;
    });
    if (state.stuckWatchdog) {
      state.stuckWatchdog.timer = 0;
      state.stuckWatchdog.collisionTicks = 0;
      state.stuckWatchdog.hadCollisionThisTick = false;
    }
    if (state.actorState) {
      if (clearTargets) {
        state.actorState.moveTarget = null;
        state.actorState.interactTarget = null;
      }
      if (state.actorState.attackAnimTimer <= 0) {
        state.actorState.pose = 'idle';
      }
    }
  }

  function handleCanvasClick(sx, sy) {
    const player = state.player;
    if (!player) return;
    const map = GameData.MAPS[player.mapId];
    if (!map) return;

    const actorState = state.actorState;
    const groundEffects = state.groundEffects;
    const worldToScreen = actions.worldToScreen;
    const screenToWorld = actions.screenToWorld;

    // 1. 몬스터 클릭 판정 (깊이 역순으로 화면 앞쪽 객체 우선)
    const sortedMobs = [...(state.monsters || [])].sort((a, b) => (b.x + b.y) - (a.x + a.y));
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
    for (const drop of state.groundDrops || []) {
      const pos = worldToScreen(drop.x, drop.y);
      if (Math.abs(sx - pos.sx) <= 26 && Math.abs(sy - (pos.sy - 10)) <= 24) {
        actorState.targetMonster = null;
        actorState.interactTarget = { kind: 'drop', ref: drop };
        return;
      }
    }

    // 5. 일반 바닥 클릭 이동 (초록색 이동 마커 표시)
    const { wx, wy } = screenToWorld(sx, sy);
    const maxW = map.width || map.size;
    const maxH = map.height || map.size;
    const clampedX = Math.max(1.8, Math.min(maxW - 1.8, wx));
    const clampedY = Math.max(1.8, Math.min(maxH - 1.8, wy));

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

  function unbindInputEvents() {
    for (const off of boundCleanups) {
      try {
        off();
      } catch (_) {}
    }
    boundCleanups = [];
  }

  function addTrackedListener(target, eventName, handler) {
    if (!target || typeof target.addEventListener !== 'function') return;
    target.addEventListener(eventName, handler);
    boundCleanups.push(() => {
      if (typeof target.removeEventListener === 'function') {
        target.removeEventListener(eventName, handler);
      }
    });
  }

  function bindInputEvents(targetCanvas = state.canvas) {
    unbindInputEvents();
    const canvas = targetCanvas || state.canvas;

    if (canvas) {
      // Apple iOS/iPadOS WebKit 멀티터치 핀치 제스처로 인한 뷰포트 배율 틀어짐 방지
      const blockWebkitGesture = (ge) => {
        if (ge && typeof ge.preventDefault === 'function') {
          ge.preventDefault();
        }
      };
      addTrackedListener(canvas, 'gesturestart', blockWebkitGesture);
      addTrackedListener(canvas, 'gesturechange', blockWebkitGesture);
      addTrackedListener(canvas, 'gestureend', blockWebkitGesture);

      addTrackedListener(canvas, 'pointerdown', (e) => {
        if (!state.player) return;
        // 멀티터치 보조 손가락·손바닥 오터치(isPrimary === false) 및 우클릭/보조 버튼 무시
        if (e && e.isPrimary === false) return;
        if (e && typeof e.button === 'number' && e.button > 0) return;
        if (state.powerSaveActive || PowerSaveManager.isPowerSaveActive()) return;
        if (e && e.pointerType === 'touch' && typeof e.preventDefault === 'function') {
          e.preventDefault();
        }
        SoundEngine.unlock();
        const backdrop = typeof document !== 'undefined' ? document.getElementById?.('modalBackdrop') : null;
        const exitBackdrop =
          typeof document !== 'undefined' ? document.getElementById?.('exitConfirmBackdrop') : null;
        const modalOpen =
          (backdrop ? !backdrop.classList.contains('hidden') : false) ||
          (exitBackdrop ? !exitBackdrop.classList.contains('hidden') : false);
        if (modalOpen) return;

        // 화면 회전·모바일 주소창 개폐 직후에도 최신 레이아웃과 즉시 동기화 후 역투영 수행
        actions.syncViewportNow?.('pointerdown');
        const rect = canvas.getBoundingClientRect();
        const liveVv = typeof window !== 'undefined' ? window.visualViewport : null;
        const { sx, sy } = mapClientPointerToCanvas(
          e.clientX,
          e.clientY,
          rect,
          canvas.width,
          canvas.height,
          liveVv
        );
        handleCanvasClick(sx, sy);
      });
    }

    if (typeof window !== 'undefined') {
      addTrackedListener(window, 'keydown', (e) => {
        if (!state.player) return;
        const activeTag = typeof document !== 'undefined' ? document.activeElement?.tagName : '';
        const backdrop = typeof document !== 'undefined' ? document.getElementById?.('modalBackdrop') : null;
        const modalOpen = Boolean(
          state.uiModalOpen || (backdrop ? !backdrop.classList.contains('hidden') : false)
        );
        if (
          shouldBlockInGameHotkey({
            modalOpen,
            activeModalType: state.activeModalType || null,
            skillBookOpen: state.activeModalType === 'skills',
            activeTag,
            powerSaveActive: Boolean(state.powerSaveActive || PowerSaveManager.isPowerSaveActive())
          })
        ) {
          return;
        }

        const k = e.key.toLowerCase();
        state.keysHeld[k] = true;

        if (k >= '1' && k <= '9') {
          e.preventDefault();
          // 키 자동반복(e.repeat)으로 인한 1·2번 고유스킬(8·9) 연타 입력 차단 (물약 등 소비 슬롯은 기존 동작 유지)
          if (!(e.repeat && (k === '8' || k === '9'))) actions.useQuickslot?.(Number(k));
        } else if (k === '0') {
          e.preventDefault();
          if (!e.repeat) actions.useQuickslot?.(10);
        } else if (k === 'q') {
          e.preventDefault();
          if (!e.repeat) actions.useSecondarySkill?.();
        } else if (k === 'f') {
          e.preventDefault();
          actions.pickupNearestOrInteract?.();
        } else if (k === ' ') {
          e.preventDefault();
          actions.toggleAutoHunt?.();
        } else if (k === 'i') {
          state.callbacks?.onOpenModal?.('inventory');
        } else if (k === 'e') {
          state.callbacks?.onOpenModal?.('equipment');
        } else if (k === 'p' && !e.ctrlKey && !e.metaKey && !e.altKey) {
          e.preventDefault();
          state.callbacks?.onOpenModal?.('tacticalform');
        } else if (k === 'b') {
          state.callbacks?.onOpenModal?.('shop');
        } else if (k === 'r') {
          state.callbacks?.onOpenModal?.('ranking');
        } else if (k === 'o') {
          state.callbacks?.onOpenModal?.('autosetting');
        } else if (k === 'm') {
          state.callbacks?.onOpenModal?.('worldmap');
        } else if (k === 't' && !e.ctrlKey && !e.metaKey && !e.altKey) {
          state.callbacks?.onOpenModal?.('talent');
        } else if (k === 'k' && !e.ctrlKey && !e.metaKey && !e.altKey) {
          e.preventDefault();
          state.callbacks?.onOpenModal?.('skills');
        } else if (k === 'y' && !e.ctrlKey && !e.metaKey && !e.altKey) {
          e.preventDefault();
          state.callbacks?.onOpenModal?.('companion');
        } else if (k === 'v' && !e.ctrlKey && !e.metaKey && !e.altKey) {
          e.preventDefault();
          state.callbacks?.onOpenModal?.('tacticalform');
        } else if (k === 'g' && !e.ctrlKey && !e.metaKey && !e.altKey) {
          e.preventDefault();
          state.callbacks?.onOpenModal?.('codex');
        } else if (k === 'h' && !e.ctrlKey && !e.metaKey && !e.altKey) {
          e.preventDefault();
          state.callbacks?.onOpenModal?.('huntreport');
        } else if (k === 'j' && !e.ctrlKey && !e.metaKey && !e.altKey) {
          e.preventDefault();
          state.callbacks?.onOpenModal?.('market');
        } else if (k === 'u' && !e.ctrlKey && !e.metaKey && !e.altKey) {
          e.preventDefault();
          state.callbacks?.onOpenModal?.('prooftower');
        } else if (k === 'n' && !e.ctrlKey && !e.metaKey && !e.altKey) {
          e.preventDefault();
          state.callbacks?.onOpenModal?.('ancientrelic');
        } else if (k === 'l' && !e.ctrlKey && !e.metaKey && !e.altKey) {
          e.preventDefault();
          state.callbacks?.onOpenModal?.('abyssrift');
        } else if (k === 'z' && !e.ctrlKey && !e.metaKey && !e.altKey) {
          e.preventDefault();
          state.callbacks?.onOpenModal?.('worldboss');
        } else if (k === 'x' && !e.ctrlKey && !e.metaKey && !e.altKey) {
          e.preventDefault();
          state.callbacks?.onOpenModal?.('sanctuarysiege');
        }
      });

      addTrackedListener(window, 'keyup', (e) => {
        state.keysHeld[e.key.toLowerCase()] = false;
      });

      addTrackedListener(window, 'focusin', (e) => {
        const tag = e.target?.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
          resetMovementInputs({ clearTargets: false });
        }
      });

      addTrackedListener(window, 'blur', () => {
        resetMovementInputs({ clearTargets: true });
      });

      addTrackedListener(window, 'pointercancel', () => {
        resetMovementInputs({ clearTargets: false });
      });

      addTrackedListener(window, 'touchend', () => {
        resetMovementInputs({ clearTargets: false });
      });

      addTrackedListener(window, 'touchcancel', () => {
        resetMovementInputs({ clearTargets: false });
      });
    }

    if (typeof document !== 'undefined') {
      addTrackedListener(document, 'visibilitychange', () => {
        if (document.hidden) {
          resetMovementInputs({ clearTargets: true });
        }
      });
    }
  }

  return {
    bindInputEvents,
    unbindInputEvents,
    handleCanvasClick,
    resetMovementInputs
  };
}
