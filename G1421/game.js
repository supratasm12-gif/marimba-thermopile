(() => {
  "use strict";

  const canvas = document.getElementById("gameCanvas");
  const ctx = canvas.getContext("2d");

  const startOverlay = document.getElementById("startOverlay");
  const endOverlay = document.getElementById("endOverlay");
  const startBtn = document.getElementById("startBtn");
  const retryBtn = document.getElementById("retryBtn");
  const headerRetryBtn = document.getElementById("headerRetryBtn");
  const coordReadout = document.getElementById("coordReadout");
  const endBadge = document.getElementById("endBadge");
  const endTitle = document.getElementById("endTitle");
  const endMessage = document.getElementById("endMessage");
  const statStage = document.getElementById("statStage");
  const statScore = document.getElementById("statScore");
  const statIntegrity = document.getElementById("statIntegrity");

  const W = canvas.width;
  const H = canvas.height;

  // Stage geometry (960x540 logical canvas)
  const RAIL_Y = [188, 282, 376];
  const RAIL_X_START = 165;
  const RAIL_X_END = 775;
  const NODE_X_BASE = [255, 345, 435, 525, 615, 705];
  const PITCHES = [
    { name: "C4", freq: 261.63 },
    { name: "D4", freq: 293.66 },
    { name: "E4", freq: 329.63 },
    { name: "G4", freq: 392.0 },
    { name: "A4", freq: 440.0 },
    { name: "C5", freq: 523.25 },
  ];

  // Web Audio synthesizer for marimba chimes & dampener thuds
  let audioCtx = null;
  function ensureAudio() {
    if (!audioCtx && (window.AudioContext || window.webkitAudioContext)) {
      const AC = window.AudioContext || window.webkitAudioContext;
      audioCtx = new AC();
    }
    if (audioCtx && audioCtx.state === "suspended") {
      audioCtx.resume().catch(() => {});
    }
  }

  function playTone(freq, duration, type = "sine", volume = 0.14) {
    if (!audioCtx) return;
    const now = audioCtx.currentTime;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(volume, now + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  function playMallet(freq) {
    playTone(freq, 0.34, "triangle", 0.16);
    playTone(freq * 4, 0.09, "sine", 0.05);
  }

  function playDampenedThud() {
    playTone(110, 0.16, "sawtooth", 0.09);
  }

  function playShortSpark() {
    playTone(185, 0.12, "square", 0.05);
  }

  // Game state
  const state = {
    mode: "title", // "title" | "playing" | "stage_clear" | "game_over"
    stage: 1,
    score: 0,
    doorPower: 0, // 0..100
    integrity: 100, // 0..100
    emberHeat: 100, // 0..100
    bpm: 78,
    beatPhase: 0, // 0..1 per beat
    dampenerActive: false,
    dampenerStrength: 0,
    dampenersEnabled: false,
    firstHintDone: false,
    time: 0,
    lastTs: 0,
    railShorts: [false, false, false],
    shortAudioCooldown: 0,
    shake: 0,
    feedback: null, // { text, color, life, x, y }
    nodes: [],
    sparks: [],
    embers: [],
    hoveredNode: -1,
  };

  function createEmbers() {
    state.embers = [];
    for (let i = 0; i < 28; i++) {
      state.embers.push({
        x: 36 + Math.random() * 110,
        y: 165 + Math.random() * 270,
        r: 1.5 + Math.random() * 3,
        vy: 14 + Math.random() * 26,
        alpha: 0.35 + Math.random() * 0.65,
        phase: Math.random() * Math.PI * 2,
      });
    }
  }

  function createNodesForStage(stageNum) {
    if (stageNum === 1) {
      // Introductory two-node thermopile: opposite charges so no same-charge short yet
      return [
        {
          id: 0,
          pitch: PITCHES[0].name,
          freq: PITCHES[0].freq,
          x: 375,
          rail: 1,
          targetY: RAIL_Y[1],
          y: RAIL_Y[1],
          charge: 1,
          heat: 68,
          strikeAnim: 0,
        },
        {
          id: 1,
          pitch: PITCHES[3].name,
          freq: PITCHES[3].freq,
          x: 565,
          rail: 1,
          targetY: RAIL_Y[1],
          y: RAIL_Y[1],
          charge: -1,
          heat: 64,
          strikeAnim: 0,
        },
      ];
    }

    // Stage 2+: full 6-node network with 3 '+' and 3 '-'
    const charges = [1, -1, 1, -1, 1, -1];
    const rails = [0, 0, 1, 1, 2, 2];
    for (let i = rails.length - 1; i > 0; i--) {
      const j = (i * 3 + stageNum) % (i + 1);
      [rails[i], rails[j]] = [rails[j], rails[i]];
    }
    return PITCHES.map((p, idx) => ({
      id: idx,
      pitch: p.name,
      freq: p.freq,
      x: NODE_X_BASE[idx],
      rail: rails[idx],
      targetY: RAIL_Y[rails[idx]],
      y: RAIL_Y[rails[idx]],
      charge: charges[idx], // +1 or -1
      heat: 72 + (idx % 3) * 8,
      strikeAnim: 0,
    }));
  }

  function startStage(stageNum) {
    state.stage = stageNum;
    state.doorPower = 0;
    state.integrity = 100;
    state.emberHeat = 100;
    state.bpm = Math.min(118, 76 + (stageNum - 1) * 8);
    state.beatPhase = 0;
    state.dampenerActive = false;
    state.dampenerStrength = 0;
    state.dampenersEnabled = stageNum >= 2;
    state.firstHintDone = stageNum >= 2;
    state.railShorts = [false, false, false];
    state.shake = 0;
    state.feedback = null;
    state.sparks = [];
    state.nodes = createNodesForStage(stageNum);
    state.mode = "playing";
    startOverlay.classList.remove("visible");
    endOverlay.classList.remove("visible");
  }

  function startGame() {
    ensureAudio();
    state.score = 0;
    startStage(1);
  }

  function handleEndAction() {
    ensureAudio();
    if (state.mode === "stage_clear") {
      startStage(state.stage + 1);
    } else {
      state.score = 0;
      startStage(1);
    }
  }

  function showEndOverlay(cleared, reason) {
    state.mode = cleared ? "stage_clear" : "game_over";
    endBadge.textContent = cleared ? "STAGE CLEAR" : "SYSTEM HALT";
    endTitle.textContent = cleared ? "Auxiliary Doors Open" : "Amphitheater Offline";
    endMessage.textContent = reason;
    statStage.textContent = String(state.stage);
    statScore.textContent = String(Math.floor(state.score));
    statIntegrity.textContent = `${Math.max(0, Math.round(state.integrity))}%`;
    retryBtn.textContent = cleared ? "Next Stage" : "Try Again";
    endOverlay.classList.add("visible");
  }

  function spawnSparks(x, y, color, count = 10) {
    for (let i = 0; i < count; i++) {
      const ang = Math.random() * Math.PI * 2;
      const spd = 40 + Math.random() * 110;
      state.sparks.push({
        x,
        y,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd,
        life: 0.35 + Math.random() * 0.25,
        maxLife: 0.6,
        color,
      });
    }
  }

  function setFeedback(text, color, x, y) {
    state.feedback = { text, color, life: 0.9, x, y };
  }

  function adjustNode(nodeIndex, action) {
    if (state.mode !== "playing") return;
    const node = state.nodes[nodeIndex];
    if (!node) return;
    ensureAudio();

    if (state.dampenerActive) {
      // Penalty for adjusting on the off-beat acoustic dampener
      state.integrity = Math.max(0, state.integrity - 11);
      state.emberHeat = Math.max(0, state.emberHeat - 4);
      state.shake = 7;
      node.strikeAnim = 0.7;
      playDampenedThud();
      spawnSparks(node.x, node.y, "#f43f5e", 8);
      setFeedback("DAMPENED!", "#fb7185", node.x, node.y - 34);
      return;
    }

    if (action === "cycle") {
      node.rail = (node.rail + 1) % RAIL_Y.length;
      node.targetY = RAIL_Y[node.rail];
    } else if (action === "flip") {
      node.charge *= -1;
    }

    node.heat = Math.min(100, node.heat + 28);
    state.emberHeat = Math.min(100, state.emberHeat + 3.5);
    node.strikeAnim = 1;
    state.firstHintDone = true;
    state.score += 15;
    playMallet(node.freq);
    spawnSparks(node.x, node.y, node.charge > 0 ? "#fcd34d" : "#2dd4bf", 10);
    setFeedback(
      action === "flip" ? `${node.pitch} ${node.charge > 0 ? "+" : "−"}` : `${node.pitch} → R${node.rail + 1}`,
      node.charge > 0 ? "#fcd34d" : "#5eead4",
      node.x,
      node.y - 34
    );
  }

  function getCanvasCoords(evt) {
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    return {
      x: Math.max(0, Math.min(canvas.width, (evt.clientX - rect.left) * scaleX)),
      y: Math.max(0, Math.min(canvas.height, (evt.clientY - rect.top) * scaleY)),
    };
  }

  function findNodeAt(x, y) {
    for (let i = 0; i < state.nodes.length; i++) {
      const n = state.nodes[i];
      if (Math.abs(x - n.x) <= 28 && Math.abs(y - n.y) <= 28) {
        return i;
      }
    }
    return -1;
  }

  canvas.addEventListener("mousemove", (evt) => {
    const { x, y } = getCanvasCoords(evt);
    state.hoveredNode = findNodeAt(x, y);
    if (coordReadout) {
      coordReadout.textContent = `PTR: ${Math.round(x)}, ${Math.round(y)}`;
    }
  });

  canvas.addEventListener("mouseleave", () => {
    state.hoveredNode = -1;
    if (coordReadout) {
      coordReadout.textContent = "PTR: —";
    }
  });

  canvas.addEventListener("click", (evt) => {
    const { x, y } = getCanvasCoords(evt);
    const idx = findNodeAt(x, y);
    if (idx !== -1) {
      adjustNode(idx, evt.shiftKey ? "flip" : "cycle");
    }
  });

  canvas.addEventListener("contextmenu", (evt) => {
    evt.preventDefault();
    const { x, y } = getCanvasCoords(evt);
    const idx = findNodeAt(x, y);
    if (idx !== -1) {
      adjustNode(idx, "flip");
    }
  });

  window.addEventListener("keydown", (evt) => {
    if (state.mode === "title" && (evt.key === "Enter" || evt.key === " ")) {
      evt.preventDefault();
      startGame();
      return;
    }
    if (state.mode !== "playing") return;
    const digit = parseInt(evt.key, 10);
    if (digit >= 1 && digit <= 6) {
      adjustNode(digit - 1, evt.shiftKey ? "flip" : "cycle");
    }
  });

  startBtn.addEventListener("click", startGame);
  retryBtn.addEventListener("click", handleEndAction);
  if (headerRetryBtn) {
    headerRetryBtn.addEventListener("click", () => {
      ensureAudio();
      state.score = 0;
      startStage(1);
    });
  }

  function evaluateRails() {
    let anyShort = false;
    for (let r = 0; r < RAIL_Y.length; r++) {
      let pos = 0;
      let neg = 0;
      for (const n of state.nodes) {
        if (n.rail === r) {
          if (n.charge > 0) pos++;
          else neg++;
        }
      }
      const isShort = pos >= 2 || neg >= 2;
      state.railShorts[r] = isShort;
      if (isShort) anyShort = true;
    }
    return anyShort;
  }

  function update(dt) {
    state.time += dt;

    // Beat / off-beat acoustic dampener clock (inactive on intro Stage 1)
    const beatsPerSec = state.bpm / 60;
    state.beatPhase = (state.beatPhase + dt * beatsPerSec) % 1;
    state.dampenerActive = state.dampenersEnabled && state.beatPhase >= 0.5 && state.beatPhase <= 0.78;
    const targetStrength = state.dampenerActive ? 1 : 0;
    state.dampenerStrength += (targetStrength - state.dampenerStrength) * Math.min(1, dt * 16);

    // Ambient embers
    for (const e of state.embers) {
      e.y -= e.vy * dt;
      e.x += Math.sin(state.time * 2 + e.phase) * 10 * dt;
      if (e.y < 155) {
        e.y = 435;
        e.x = 36 + Math.random() * 110;
      }
    }

    // Sparks
    for (let i = state.sparks.length - 1; i >= 0; i--) {
      const s = state.sparks[i];
      s.x += s.vx * dt;
      s.y += s.vy * dt;
      s.life -= dt;
      if (s.life <= 0) state.sparks.splice(i, 1);
    }

    if (state.feedback) {
      state.feedback.life -= dt;
      state.feedback.y -= 18 * dt;
      if (state.feedback.life <= 0) state.feedback = null;
    }

    if (state.shake > 0) {
      state.shake = Math.max(0, state.shake - dt * 24);
    }

    if (state.mode !== "playing") {
      // Gentle idle animation on title screen
      for (const n of state.nodes) {
        n.y += (n.targetY - n.y) * Math.min(1, dt * 10);
        n.strikeAnim = Math.max(0, n.strikeAnim - dt * 3);
      }
      return;
    }

    // Update nodes
    let totalHeat = 0;
    const coolRate = 2.6 + (state.stage - 1) * 0.45;
    for (const n of state.nodes) {
      n.y += (n.targetY - n.y) * Math.min(1, dt * 14);
      n.strikeAnim = Math.max(0, n.strikeAnim - dt * 3.4);
      n.heat = Math.max(10, n.heat - coolRate * dt);
      totalHeat += n.heat;
    }

    const avgHeat = totalHeat / state.nodes.length;
    state.emberHeat = Math.max(0, state.emberHeat - (1.8 + (state.stage - 1) * 0.35) * dt);

    const anyShort = evaluateRails();
    state.shortAudioCooldown = Math.max(0, state.shortAudioCooldown - dt);

    if (anyShort) {
      // Short circuit drains integrity & door power
      state.integrity = Math.max(0, state.integrity - 11.5 * dt);
      state.doorPower = Math.max(0, state.doorPower - 5.5 * dt);
      state.shake = Math.max(state.shake, 3);
      if (state.shortAudioCooldown <= 0) {
        playShortSpark();
        state.shortAudioCooldown = 0.28;
      }
      for (let r = 0; r < RAIL_Y.length; r++) {
        if (state.railShorts[r] && Math.random() < 0.35) {
          spawnSparks(
            RAIL_X_START + Math.random() * (RAIL_X_END - RAIL_X_START),
            RAIL_Y[r],
            "#f43f5e",
            2
          );
        }
      }
    } else {
      // Clean thermopile flow charges the auxiliary doors
      const heatFactor = (avgHeat / 100) * (0.45 + 0.55 * (state.emberHeat / 100));
      const gain = (7.2 + state.stage * 0.6) * heatFactor;
      state.doorPower = Math.min(100, state.doorPower + gain * dt);
      state.score += gain * 4 * dt;
    }

    if (state.doorPower >= 100) {
      playMallet(523.25);
      showEndOverlay(true, "Clean thermopile resonance unlocked the auxiliary doors.");
    } else if (state.integrity <= 0) {
      showEndOverlay(false, "Too many rail shorts or dampened strikes fractured the network.");
    } else if (state.emberHeat <= 0) {
      showEndOverlay(false, "The ember hearth cooled before the auxiliary doors could open.");
    }
  }

  function drawAmphitheater() {
    // Low-contrast dark amphitheater backdrop to make usable foreground objects pop
    const bgGrad = ctx.createRadialGradient(W * 0.5, H * 0.52, 40, W * 0.5, H * 0.52, 560);
    bgGrad.addColorStop(0, "#1d1510");
    bgGrad.addColorStop(0.6, "#120d0a");
    bgGrad.addColorStop(1, "#0a0705");
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, W, H);

    // Subtle terraced amphitheater seating arcs (low contrast background)
    ctx.save();
    for (let i = 1; i <= 5; i++) {
      ctx.beginPath();
      ctx.ellipse(W * 0.5, H * 0.52, 260 + i * 72, 145 + i * 48, 0, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(180, 140, 88, ${0.09 - i * 0.012})`;
      ctx.lineWidth = 2;
      ctx.stroke();
    }
    ctx.restore();
  }

  function drawEmberHearth() {
    const heatNorm = state.emberHeat / 100;
    const x = 32;
    const y = 148;
    const w = 122;
    const h = 304;

    const glow = ctx.createRadialGradient(x + w * 0.5, y + h * 0.5, 10, x + w * 0.5, y + h * 0.5, 130);
    glow.addColorStop(0, `rgba(245, 158, 11, ${0.2 + 0.35 * heatNorm})`);
    glow.addColorStop(1, "rgba(245, 158, 11, 0)");
    ctx.fillStyle = glow;
    ctx.fillRect(0, 90, 210, 420);

    ctx.fillStyle = "#22140d";
    ctx.strokeStyle = heatNorm > 0.25 ? "rgba(245, 158, 11, 0.55)" : "rgba(244, 63, 94, 0.65)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, 14);
    ctx.fill();
    ctx.stroke();

    // Heat bar fill inside hearth
    const fillH = (h - 24) * heatNorm;
    const fGrad = ctx.createLinearGradient(0, y + h - 12, 0, y + 12);
    fGrad.addColorStop(0, "#ea580c");
    fGrad.addColorStop(0.5, "#f59e0b");
    fGrad.addColorStop(1, "#fcd34d");
    ctx.fillStyle = fGrad;
    ctx.globalAlpha = 0.28 + 0.35 * heatNorm;
    ctx.beginPath();
    ctx.roundRect(x + 12, y + h - 12 - fillH, w - 24, fillH, 8);
    ctx.fill();
    ctx.globalAlpha = 1;

    // Floating embers
    for (const e of state.embers) {
      ctx.fillStyle = `rgba(252, 211, 77, ${e.alpha * (0.25 + 0.75 * heatNorm)})`;
      ctx.beginPath();
      ctx.arc(e.x, e.y, e.r, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.fillStyle = "#fde68a";
    ctx.font = "700 11px Segoe UI, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("EMBERS", x + w * 0.5, y + 26);
    ctx.font = "700 16px Segoe UI, sans-serif";
    ctx.fillText(`${Math.round(state.emberHeat)}%`, x + w * 0.5, y + h - 22);
  }

  function drawAuxiliaryDoors() {
    const p = state.doorPower / 100;
    const x = 786;
    const y = 148;
    const w = 140;
    const h = 304;

    ctx.fillStyle = "#161210";
    ctx.strokeStyle = p > 0.75 ? "rgba(45, 212, 191, 0.75)" : "rgba(212, 162, 89, 0.45)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, 14);
    ctx.fill();
    ctx.stroke();

    // Inner light beam widening as doors open
    const gap = 8 + p * (w - 36);
    const beam = ctx.createLinearGradient(x + w * 0.5, y, x + w * 0.5, y + h);
    beam.addColorStop(0, `rgba(45, 212, 191, ${0.18 + p * 0.6})`);
    beam.addColorStop(0.5, `rgba(252, 211, 77, ${0.22 + p * 0.55})`);
    beam.addColorStop(1, `rgba(45, 212, 191, ${0.18 + p * 0.6})`);
    ctx.fillStyle = beam;
    ctx.fillRect(x + w * 0.5 - gap * 0.5, y + 40, gap, h - 80);

    // Left and right sliding door leaves
    const leafW = Math.max(10, (w - 24 - gap) * 0.5);
    ctx.fillStyle = "#3a281d";
    ctx.strokeStyle = "rgba(212, 162, 89, 0.45)";
    ctx.fillRect(x + 12, y + 40, leafW, h - 80);
    ctx.strokeRect(x + 12, y + 40, leafW, h - 80);
    ctx.fillRect(x + w - 12 - leafW, y + 40, leafW, h - 80);
    ctx.strokeRect(x + w - 12 - leafW, y + 40, leafW, h - 80);

    ctx.fillStyle = "#f7ead7";
    ctx.font = "700 11px Segoe UI, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("AUXILIARY DOORS", x + w * 0.5, y + 26);
    ctx.fillStyle = p >= 0.99 ? "#5eead4" : "#fcd34d";
    ctx.font = "700 16px Segoe UI, sans-serif";
    ctx.fillText(`${Math.round(state.doorPower)}%`, x + w * 0.5, y + h - 18);
  }

  function drawRails() {
    for (let r = 0; r < RAIL_Y.length; r++) {
      const y = RAIL_Y[r];
      const isShort = state.railShorts[r];

      // Rail glow
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(RAIL_X_START, y);
      ctx.lineTo(RAIL_X_END, y);
      ctx.lineWidth = isShort ? 14 : 10;
      ctx.strokeStyle = isShort
        ? `rgba(244, 63, 94, ${0.28 + 0.16 * Math.sin(state.time * 28)})`
        : "rgba(245, 158, 11, 0.16)";
      ctx.stroke();

      // Solid brass rail
      ctx.lineWidth = 4;
      ctx.strokeStyle = isShort ? "#fb7185" : "#d4a259";
      ctx.stroke();

      // Flowing current dashes when safe
      if (!isShort && state.mode === "playing") {
        ctx.setLineDash([12, 18]);
        ctx.lineDashOffset = -state.time * 75;
        ctx.lineWidth = 2;
        ctx.strokeStyle = "rgba(252, 211, 77, 0.85)";
        ctx.stroke();
        ctx.setLineDash([]);
      }
      ctx.restore();

      // Rail label
      ctx.fillStyle = isShort ? "#fb7185" : "#bfa88d";
      ctx.font = "700 11px Segoe UI, sans-serif";
      ctx.textAlign = "right";
      ctx.fillText(`R${r + 1}`, RAIL_X_START - 12, y + 4);
    }
  }

  function drawDampeners() {
    const s = state.dampenerStrength;
    if (s <= 0.02) return;

    // Translucent acoustic dampener veil over the stage
    ctx.save();
    ctx.fillStyle = `rgba(244, 63, 94, ${0.08 * s})`;
    ctx.fillRect(RAIL_X_START, 145, RAIL_X_END - RAIL_X_START, 310);

    // Clamping brass felt bars between rails
    const barH = 12 * s;
    ctx.fillStyle = `rgba(190, 18, 60, ${0.55 * s})`;
    ctx.fillRect(RAIL_X_START, 145, RAIL_X_END - RAIL_X_START, barH);
    ctx.fillRect(RAIL_X_START, 455 - barH, RAIL_X_END - RAIL_X_START, barH);
    ctx.restore();
  }

  function drawNodes() {
    for (let i = 0; i < state.nodes.length; i++) {
      const n = state.nodes[i];
      const isHover = state.hoveredNode === i && state.mode === "playing";
      const isShort = state.railShorts[n.rail];
      const scale = 1 + n.strikeAnim * 0.14 + (isHover ? 0.06 : 0);

      ctx.save();
      ctx.translate(n.x, n.y);
      ctx.scale(scale, scale);

      // Shadow
      ctx.fillStyle = "rgba(0, 0, 0, 0.45)";
      ctx.beginPath();
      ctx.roundRect(-24, -22, 48, 52, 10);
      ctx.fill();

      // Rosewood marimba bar body
      const fill = n.charge > 0 ? "#4a2511" : "#103234";
      const stroke = isShort
        ? "#fb7185"
        : n.charge > 0
          ? "#fcd34d"
          : "#2dd4bf";

      ctx.fillStyle = fill;
      ctx.strokeStyle = stroke;
      ctx.lineWidth = isHover ? 3 : 2;
      ctx.beginPath();
      ctx.roundRect(-24, -26, 48, 52, 10);
      ctx.fill();
      ctx.stroke();

      // Charge symbol (+ or -)
      ctx.fillStyle = stroke;
      ctx.font = "700 22px Segoe UI, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(n.charge > 0 ? "+" : "−", 0, -4);

      // Pitch label
      ctx.fillStyle = "#f7ead7";
      ctx.font = "600 10px Segoe UI, sans-serif";
      ctx.fillText(n.pitch, 0, 15);

      // Heat mini-bar at top
      const hW = 32 * (n.heat / 100);
      ctx.fillStyle = "rgba(0, 0, 0, 0.45)";
      ctx.fillRect(-16, -22, 32, 3);
      ctx.fillStyle = n.charge > 0 ? "#fbbf24" : "#5eead4";
      ctx.fillRect(-16, -22, hW, 3);

      // Key hint badge
      ctx.fillStyle = "rgba(18, 13, 10, 0.85)";
      ctx.beginPath();
      ctx.arc(20, -22, 8, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#e6d5be";
      ctx.font = "700 9px Segoe UI, sans-serif";
      ctx.fillText(String(i + 1), 20, -21);

      ctx.restore();
    }

    // Short first-interaction hint over Node 1 on Stage 1 until completed
    if (state.mode === "playing" && !state.firstHintDone && state.nodes.length > 0) {
      const n0 = state.nodes[0];
      const bob = Math.sin(state.time * 5) * 4;
      const hx = n0.x;
      const hy = n0.y - 54 + bob;
      ctx.save();
      ctx.fillStyle = "rgba(18, 12, 8, 0.92)";
      ctx.strokeStyle = "#fcd34d";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.roundRect(hx - 78, hy - 14, 156, 26, 8);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = "#fde68a";
      ctx.font = "700 11px Segoe UI, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("Click to stoke & shift", hx, hy - 1);
      ctx.restore();
    }
  }

  function drawHUD() {
    // Top bar
    ctx.fillStyle = "rgba(16, 11, 8, 0.72)";
    ctx.fillRect(0, 0, W, 64);
    ctx.strokeStyle = "rgba(212, 162, 89, 0.25)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, 64);
    ctx.lineTo(W, 64);
    ctx.stroke();

    ctx.textAlign = "left";
    ctx.fillStyle = "#fcd34d";
    ctx.font = "700 15px Segoe UI, sans-serif";
    ctx.fillText(`STAGE ${state.stage}`, 24, 28);
    ctx.fillStyle = "#bfa88d";
    ctx.font = "600 12px Segoe UI, sans-serif";
    ctx.fillText(`SCORE ${Math.floor(state.score)}`, 24, 48);

    // Integrity bar
    ctx.textAlign = "right";
    ctx.fillStyle = state.integrity < 30 ? "#fb7185" : "#e6d5be";
    ctx.font = "700 12px Segoe UI, sans-serif";
    ctx.fillText(`INTEGRITY ${Math.round(state.integrity)}%`, W - 24, 26);

    ctx.fillStyle = "rgba(255, 255, 255, 0.12)";
    ctx.beginPath();
    ctx.roundRect(W - 194, 34, 170, 10, 5);
    ctx.fill();
    ctx.fillStyle = state.integrity < 30 ? "#f43f5e" : "#2dd4bf";
    ctx.beginPath();
    ctx.roundRect(W - 194, 34, 170 * (state.integrity / 100), 10, 5);
    ctx.fill();

    // Bottom beat / off-beat dampener metronome bar
    const mX = 240;
    const mY = 486;
    const mW = 480;
    const mH = 22;

    ctx.fillStyle = "rgba(16, 11, 8, 0.85)";
    ctx.strokeStyle = state.dampenerActive ? "rgba(244, 63, 94, 0.8)" : "rgba(212, 162, 89, 0.35)";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.roundRect(mX, mY, mW, mH, 11);
    ctx.fill();
    ctx.stroke();

    // Highlight off-beat dampener window (0.50 .. 0.78)
    ctx.fillStyle = "rgba(244, 63, 94, 0.35)";
    ctx.fillRect(mX + mW * 0.5, mY + 2, mW * 0.28, mH - 4);

    // Sweeping playhead
    const px = mX + mW * state.beatPhase;
    ctx.fillStyle = state.dampenerActive ? "#fb7185" : "#fcd34d";
    ctx.beginPath();
    ctx.roundRect(px - 3, mY - 3, 6, mH + 6, 3);
    ctx.fill();

    ctx.textAlign = "center";
    ctx.font = "700 11px Segoe UI, sans-serif";
    ctx.fillStyle = !state.dampenersEnabled
      ? "#94a3b8"
      : state.dampenerActive
        ? "#fb7185"
        : "#fcd34d";
    ctx.fillText(
      !state.dampenersEnabled
        ? "INTRO — DAMPENERS INACTIVE"
        : state.dampenerActive
          ? "OFF-BEAT DAMPENERS ACTIVE — HOLD"
          : "OPEN BEAT — ADJUST NODES",
      W * 0.5,
      mY - 10
    );
  }

  function drawSparksAndFeedback() {
    for (const s of state.sparks) {
      ctx.globalAlpha = Math.max(0, s.life / s.maxLife);
      ctx.fillStyle = s.color;
      ctx.beginPath();
      ctx.arc(s.x, s.y, 2.5, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    if (state.feedback) {
      ctx.save();
      ctx.globalAlpha = Math.max(0, Math.min(1, state.feedback.life * 1.4));
      ctx.font = "700 13px Segoe UI, sans-serif";
      ctx.textAlign = "center";
      ctx.fillStyle = state.feedback.color;
      ctx.fillText(state.feedback.text, state.feedback.x, state.feedback.y);
      ctx.restore();
    }

    // Short first-interaction hint over Node 1 on Stage 1 until completed
    if (state.mode === "playing" && !state.firstHintDone && state.nodes.length > 0) {
      const n0 = state.nodes[0];
      const bob = Math.sin(state.time * 5) * 4;
      const hx = n0.x;
      const hy = n0.y - 54 + bob;
      ctx.save();
      ctx.fillStyle = "rgba(18, 12, 8, 0.92)";
      ctx.strokeStyle = "#fcd34d";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.roundRect(hx - 78, hy - 14, 156, 26, 8);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = "#fde68a";
      ctx.font = "700 11px Segoe UI, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("Click to stoke & shift", hx, hy - 1);
      ctx.restore();
    }
  }

  function render() {
    ctx.save();
    if (state.shake > 0.2) {
      ctx.translate((Math.random() - 0.5) * state.shake, (Math.random() - 0.5) * state.shake);
    }

    drawAmphitheater();
    drawEmberHearth();
    drawAuxiliaryDoors();
    drawRails();
    drawDampeners();
    drawNodes();
    drawSparksAndFeedback();
    drawHUD();

    ctx.restore();
  }

  // Single requestAnimationFrame loop
  function frame(ts) {
    if (!state.lastTs) state.lastTs = ts;
    const dt = Math.min(0.05, (ts - state.lastTs) / 1000);
    state.lastTs = ts;

    update(dt);
    render();
    requestAnimationFrame(frame);
  }

  // Initialize title scene
  createEmbers();
  state.nodes = createNodesForStage(1);
  requestAnimationFrame(frame);
})();
