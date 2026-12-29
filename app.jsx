/* App root — wires panels + viewport */

const { useState: useS, useEffect: useE, useRef: useR } = React;

const SIM = window.KNSim.createSim();
window.SIM = SIM;
window.KNDisc.initDisc(SIM);
window.KNSim.initBinary(SIM);
// seed a couple of bodies so the first frame is interesting
(function seed() {
  for (const it of [
    { name: 'PL-01 Rocky',    kind: 'planet', radius: 0.30, binding: 2.5, x: 12,  y: 0, vx: 0,    vy: 0.35 },
    { name: 'GG-01 Gas',      kind: 'gas',    radius: 0.55, binding: 0.9, x: -16, y: 4, vx: -0.05, vy: -0.30 },
    { name: 'SS-01 Crewed',   kind: 'ship',   radius: 0.02, binding: 8.0, x: 0,   y: 9, vx: -0.40, vy: 0 },
  ]) window.KNSim.addBody(SIM, it);
  SIM.selectedId = SIM.bodies[2].id;
})();
// Restore the user's last session (params + the scene they built). Runs after
// the seed so a saved scene replaces the defaults instead of stacking on them.
window.KNSim.applyConfig(SIM);

function App() {
  const [, setTick] = useS(0);
  const [playing, setPlaying] = useS(true);
  const [timescale, setTimescale] = useS(() => isFinite(SIM.timescale) ? SIM.timescale : 1);
  const force = () => setTick((t) => t + 1);
  const canvasRef = useR(null);      // Canvas2D fallback
  const canvas3dRef = useR(null);    // WebGL 3D (render3d.mjs)

  // 3D render mode: default ON, persisted; falls back to 2D when the module /
  // WebGL context is unavailable. render3d.mjs is an ES module so it loads
  // after the Babel scripts — poll until window.KNRender3D appears.
  const [mode3d, setMode3d] = useS(() => localStorage.getItem('kn_render3d') !== '0');
  const [r3dReady, setR3dReady] = useS(() => !!window.KNRender3D);
  useE(() => {
    if (r3dReady) return;
    const onReady = () => setR3dReady(true);
    window.addEventListener('kn3d-ready', onReady);
    if (window.KNRender3D) setR3dReady(true);
    return () => window.removeEventListener('kn3d-ready', onReady);
  }, [r3dReady]);
  const use3D = mode3d && r3dReady;

  // Central manager for the floating viewport windows (tidal / MHD / field /
  // observer): one persisted open-state map + a dock, so they are managed from
  // one place instead of each mounting on its own terms. See drag-move.js.
  const winMgr = knUseWinManager();

  // Canvas-first chrome state: collapsible floating glassmorphic drawers,
  // About modal, and compact HUD popovers (layers / scopes).
  const [leftOpen, setLeftOpen] = useS(() => localStorage.getItem('kn_left_open') !== '0');
  const [rightOpen, setRightOpen] = useS(() => localStorage.getItem('kn_right_open') === '1');
  const [aboutOpen, setAboutOpen] = useS(false);
  const [openMenu, setOpenMenu] = useS(null); // 'layers' | 'scopes' | null
  function toggleLeft() {
    setLeftOpen((v) => { const n = !v; localStorage.setItem('kn_left_open', n ? '1' : '0'); return n; });
  }
  function toggleRight() {
    setRightOpen((v) => { const n = !v; localStorage.setItem('kn_right_open', n ? '1' : '0'); return n; });
  }
  useE(() => {
    if (!aboutOpen && !openMenu) return;
    function onEsc(e) {
      if (e.key === 'Escape') { setAboutOpen(false); setOpenMenu(null); }
    }
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [aboutOpen, openMenu]);

  // Attach / detach the WebGL renderer to the 3D canvas.
  useE(() => {
    if (!use3D) return;
    const ok = window.KNRender3D.attach(canvas3dRef.current);
    if (!ok) { setMode3d(false); return; }
    return () => { SIM.view.mode3d = false; window.KNRender3D.detach(); };
  }, [use3D]);

  function toggleMode3d() {
    const next = !mode3d;
    localStorage.setItem('kn_render3d', next ? '1' : '0');
    if (!next) SIM.view.mode3d = false;
    setMode3d(next);
  }

  // Re-render the whole tree when the UI language changes.
  useE(() => window.KNi18n.subscribe(force), []);

  // Persist the chosen configuration so it survives a reload. saveConfig diffs
  // internally, so the 1 s timer only writes when something actually changed;
  // visibility/pagehide flushes capture edits made right before leaving.
  useE(() => {
    // Re-read on mount so a layout swap (mobile→desktop) picks up edits the
    // other root flushed on unmount, not just the page-load snapshot.
    if (window.KNSim.applyConfig(SIM)) force();
    const id = setInterval(() => window.KNSim.saveConfig(SIM), 1000);
    const flush = () => window.KNSim.saveConfig(SIM);
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', flush);
    return () => {
      clearInterval(id);
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', flush);
      flush();
    };
  }, []);

  // Unified pointer interaction (placement / aim / pan / select). In 3D mode
  // the same handlers run against the WebGL canvas: screenToWorld raycasts the
  // camera onto the equatorial plane, so placement/aim/grab stay world-exact
  // from any angle; right-drag (or Ctrl+drag) orbits the camera.
  useE(() => {
    const c = use3D ? canvas3dRef.current : canvasRef.current;
    if (!c) return;
    let pan = null;
    let orbit = null;
    let suppressClick = false;
    let downAt = null;
    let lastDown = null;        // first-press hit {kind,bodyId,sx,sy,t}; lets a
                                // double-click resolve a body that drifted between clicks
    let grab = null;            // active body/companion grab (hold→move, drag→re-aim)
    let longPressTimer = null;  // fires → enter reposition mode

    function rectOf() { return c.getBoundingClientRect(); }
    function clientToCanvas(e) {
      const r = rectOf();
      return { sx: e.clientX - r.left, sy: e.clientY - r.top, w: r.width, h: r.height, inside:
        e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom };
    }

    // Hit testing / star radius / grab-reposition are shared with the mobile
    // root via window.KNInteract (interaction-core.js); desktop uses the default
    // mouse-sized thresholds.
    const hitTestGrabbable = (sx, sy, w, h) => window.KNInteract.hitTestGrabbable(SIM, sx, sy, w, h);
    const moveGrabTo = (g, wx, wy) => window.KNInteract.moveGrabTo(SIM, g, wx, wy);

    // Release any in-progress grab and unfreeze its target.
    function clearGrab() {
      if (grab) {
        if (grab.kind === 'companion') { if (SIM.binary) SIM.binary.held = false; }
        else { const b = SIM.bodies.find((x) => x.id === grab.bodyId); if (b) b.held = false; }
      }
      clearTimeout(longPressTimer);
      longPressTimer = null;
      SIM.moving = null;
      grab = null;
    }

    function onMove(e) {
      const { sx, sy, w, h, inside } = clientToCanvas(e);
      // camera orbit (3D)
      if (orbit) {
        window.KNRender3D.orbitBy(e.clientX - orbit.x, e.clientY - orbit.y);
        orbit = { x: e.clientX, y: e.clientY };
        return;
      }
      // update placement ghost
      if (SIM.placement) {
        const [wx, wy] = window.KNSim.screenToWorld(SIM, w, h, sx, sy);
        SIM.placement.wx = wx; SIM.placement.wy = wy;
        SIM.placement.inCanvas = inside;
      }
      // update aim pull
      if (SIM.aiming && SIM.aiming.isAiming) {
        SIM.aiming.pullSx = sx; SIM.aiming.pullSy = sy;
      }
      // grab: reposition (hold) or hand off to velocity re-aim (drag)
      if (grab) {
        const dist = Math.hypot(sx - grab.startSx, sy - grab.startSy);
        if (grab.mode === 'move') {
          const [wx, wy] = window.KNSim.screenToWorld(SIM, w, h, sx, sy);
          moveGrabTo(grab, wx, wy);
        } else if (grab.mode === 'pending' && dist > 5) {
          clearTimeout(longPressTimer);
          longPressTimer = null;
          if (grab.kind === 'companion') {
            SIM.aiming = { kind: 'companion', isAiming: true, pullSx: sx, pullSy: sy };
          } else {
            SIM.aiming = { bodyId: grab.bodyId, isAiming: true, pullSx: sx, pullSy: sy };
          }
          grab = null;
        }
        return;
      }
      // pan — anchored to the world point grabbed at mousedown, so it is exact
      // both in the flat 2D view and under any tilted 3D camera (plane raycast).
      if (pan) {
        const [wxN, wyN] = window.KNSim.screenToWorld(SIM, w, h, sx, sy);
        SIM.view.ox += wxN - pan.wx0;
        SIM.view.oy += wyN - pan.wy0;
        SIM.view.userZoomed = true;   // manual camera wins over resize auto-fit
      }
    }

    function onUp(e) {
      const { sx, sy, w, h, inside } = clientToCanvas(e);
      // 0) End camera orbit
      if (orbit) {
        orbit = null;
        suppressClick = true; setTimeout(() => { suppressClick = false; }, 60);
        return;
      }
      // 1) Placement release: commit body + enter aim mode
      if (SIM.placement) {
        if (inside) {
          setPlaying(false);   // placed → pause until a fling or double-click resumes
          const [wx, wy] = window.KNSim.screenToWorld(SIM, w, h, sx, sy);
          const it = SIM.placement.item;
          if (it.isCompanion) {
            // Companion placement: set up binary at world pos with default circular v
            window.KNSim.placeCompanion(SIM, wx, wy);
            // Default the camera to the conserved barycentre so both stars stay
            // framed as they orbit (user can switch back via FRAME · FREE).
            SIM.view.frame = 'com';
            const vc = Math.sqrt(SIM.params.M / Math.max(0.5, Math.hypot(wx, wy)));
            window.KNSim.logEv(SIM, 'good', trp(
              'companion placed at r={r} M · v_circ={v} c — drag to override',
              { r: Math.hypot(wx, wy).toFixed(2), v: vc.toFixed(3) }));
          } else {
            const prefix = { planet:'PL', gas:'GG', star:'ST', ship:'SS', probe:'PR' }[it.kind];
            const suffix = window.__bumpName(it.kind);
            // Drop straight onto a stable circular orbit (no pickup/aim step);
            // drag from the body to fling it, or double-click to re-stabilise.
            const rr = Math.max(0.5, Math.hypot(wx, wy));
            const vc = window.KNphysics.circularSpeed(rr, SIM.params.M, SIM.params.Q) || Math.sqrt(SIM.params.M / rr);
            const dir = Math.sign(SIM.params.a || 1);
            const id = window.KNSim.addBody(SIM, {
              name: `${prefix}-${suffix} ${it.name.split(' ')[0]}`,
              kind: it.kind, radius: it.radius, binding: it.binding, charge: it.charge || 0,
              x: wx, y: wy, vx: -wy / rr * vc * dir, vy: wx / rr * vc * dir,
            });
            SIM.selectedId = id;
            window.KNSim.logEv(SIM, 'good', trp(
              '{name} placed at r={r} M — drag from body to launch',
              { name: tr(it.name, it.name_zh), r: Math.hypot(wx,wy).toFixed(2) }));
          }
          SIM.placement = null;
          suppressClick = true; setTimeout(() => { suppressClick = false; }, 80);
        }
        // Released outside the canvas: keep the item armed so a later click on the
        // target point drops it (click-to-arm, then click-to-place). ESC cancels.
        pan = null;
        force();
        return;
      }
      // 2) Aim release: commit velocity
      if (SIM.aiming && SIM.aiming.isAiming) {
        if (SIM.aiming.kind === 'companion') {
          const bin = SIM.binary;
          if (bin) {
            const [bx, by] = window.KNSim.worldToScreen(SIM, w, h, bin.x2, bin.y2);
            const dx = sx - bx, dy = sy - by;
            const dragPx = Math.hypot(dx, dy);
            // Tiny drag → keep the stable circular default we set at placement.
            if (dragPx > 4) {
              const vScale = 0.08;
              const vx2 = -dx / SIM.view.scale * vScale;
              const vy2 = -dy / SIM.view.scale * vScale;
              window.KNSim.setBinaryVelocity(SIM, vx2, vy2);
              const v = Math.hypot(bin.vx2, bin.vy2);
              window.KNSim.logEv(SIM, 'good', trp('companion launched · v₀ = {v} c (primary recoils)', { v: v.toFixed(3) }));
            } else {
              window.KNSim.logEv(SIM, 'good', tr('companion retains stable v_circ', '伴星維持穩定 v_circ'));
            }
          }
        } else {
          const body = SIM.bodies.find((b) => b.id === SIM.aiming.bodyId);
          if (body) {
            const [bx, by] = window.KNSim.worldToScreen(SIM, w, h, body.x, body.y);
            const dx = sx - bx;
            const dy = sy - by;
            const vScale = 0.08;
            body.vx = -dx / SIM.view.scale * vScale;
            body.vy = -dy / SIM.view.scale * vScale;
            const v = Math.hypot(body.vx, body.vy);
            window.KNSim.logEv(SIM, 'good', trp('{name} launched · v₀ = {v} c', { name: body.name, v: v.toFixed(3) }));
          }
        }
        setPlaying(true);   // fling committed → resume play
        SIM.aiming = null;
        pan = null;
        suppressClick = true; setTimeout(() => { suppressClick = false; }, 80);
        force();
        return;
      }
      // 2.5) Grab release: commit reposition (drag→re-aim already handed off above)
      if (grab) {
        if (grab.mode === 'move') {
          let r = 0;
          if (grab.kind === 'companion') { r = SIM.binary ? SIM.binary.d : 0; }
          else { const b = SIM.bodies.find((x) => x.id === grab.bodyId); r = b ? Math.hypot(b.x, b.y) : 0; }
          window.KNSim.logEv(SIM, 'good', trp('{label} repositioned · r = {r} M', { label: grab.label, r: r.toFixed(2) }));
          suppressClick = true; setTimeout(() => { suppressClick = false; }, 80);
        }
        clearGrab();
        force();
        return;
      }
      // 3) End pan
      if (pan) {
        const moved = Math.hypot(e.clientX - pan.x, e.clientY - pan.y);
        pan = null;
        if (moved > 4) { suppressClick = true; setTimeout(() => { suppressClick = false; }, 60); }
      }
    }

    function onDown(e) {
      const { sx, sy, w, h } = clientToCanvas(e);
      downAt = { sx, sy };
      // 3D camera orbit: right button (or Ctrl+left). Takes priority over every
      // scene interaction so the view can be inspected mid-placement too.
      if (use3D && (e.button === 2 || (e.button === 0 && e.ctrlKey))) {
        orbit = { x: e.clientX, y: e.clientY };
        e.preventDefault();
        return;
      }
      if (e.button !== 0) return;
      // Aiming-armed (just-placed body/companion, not yet flung): start the
      // slingshot ONLY when the press begins on that held object. A press
      // elsewhere commits it as-is and falls through to normal interaction, so it
      // can no longer be flung from empty space.
      if (SIM.aiming && !SIM.aiming.isAiming) {
        let onAimTarget = false;
        if (SIM.aiming.kind === 'companion') {
          const bin = SIM.binary;
          if (bin && bin.enabled) {
            const [bx, by] = window.KNSim.worldToScreen(SIM, w, h, bin.x2, bin.y2);
            const rr = Math.max(18, starVisualR(bin.M2, bin.Q2, bin.a2, bin.type, bin.R_star2) + 8);
            onAimTarget = Math.hypot(sx - bx, sy - by) <= rr;
          }
        } else {
          const body = SIM.bodies.find((b) => b.id === SIM.aiming.bodyId);
          if (body) {
            const [bx, by] = window.KNSim.worldToScreen(SIM, w, h, body.x, body.y);
            onAimTarget = Math.hypot(sx - bx, sy - by) <= 24;
          }
        }
        if (onAimTarget) {
          SIM.aiming.isAiming = true;
          SIM.aiming.pullSx = sx;
          SIM.aiming.pullSy = sy;
          e.preventDefault();
          return;
        }
        SIM.aiming = null;   // pressed off the held object → commit it; handle normally
        force();
      }
      // Grab an existing body / companion: long-press → reposition, drag → re-aim v₀
      if (!SIM.placement && !SIM.aiming) {
        const hit = hitTestGrabbable(sx, sy, w, h);
        if (hit) {
          if (hit.kind === 'body') SIM.selectedId = hit.bodyId;
          grab = { ...hit, startSx: sx, startSy: sy, mode: 'pending' };
          lastDown = { kind: hit.kind, bodyId: hit.bodyId, sx, sy, t: performance.now() };
          longPressTimer = setTimeout(() => {
            if (grab && grab.mode === 'pending') {
              grab.mode = 'move';
              if (grab.kind === 'companion') { if (SIM.binary) SIM.binary.held = true; }
              else { const b = SIM.bodies.find((x) => x.id === grab.bodyId); if (b) b.held = true; }
              SIM.moving = { kind: grab.kind, bodyId: grab.bodyId };
              setPlaying(false);   // long-press pauses and STAYS paused after release
              window.KNSim.logEv(SIM, 'amber', trp('{label} — hold-drag to reposition', { label: grab.label }));
              force();
            }
          }, 300);
          e.preventDefault();
          return;
        }
      }
      // Otherwise: drag empty space to pan the view — but only in 'free' frame
      // and never while placing/aiming (a press to drop a body must not also arm
      // a pan, which would otherwise leak past the release and stick the view to
      // the cursor). A locked reference frame drives view.ox/oy itself.
      if (!SIM.placement && !SIM.aiming && (!SIM.view.frame || SIM.view.frame === 'free')) {
        const [wx0, wy0] = window.KNSim.screenToWorld(SIM, w, h, sx, sy);
        pan = { x: e.clientX, y: e.clientY, wx0, wy0 };
      }
    }

    // Star draw-radius shared with the mobile root via window.KNInteract.
    const starVisualR = (M, Q, a, type, R_star) => window.KNInteract.starVisualR(SIM, M, Q, a, type, R_star);

    // Double-click → snap onto a classical stable periodic orbit.
    //  · a binary star (primary or companion) circularises the whole pair
    //  · any other body keeps its direction but takes the local v_circ
    function onDblClick(e) {
      if (SIM.placement || SIM.aiming) return;
      const { sx, sy, w, h } = clientToCanvas(e);
      // A body drifts between the two clicks, so a live hit-test at the cursor can
      // miss it; fall back to whatever the first press hit, if recent and nearby.
      const recent = lastDown && (performance.now() - lastDown.t < 700)
        && Math.hypot(sx - lastDown.sx, sy - lastDown.sy) < 44;
      // Binary star first (primary at x1,y1 / companion at x2,y2)
      if (SIM.binary && SIM.binary.enabled) {
        const bin = SIM.binary;
        const [c2x, c2y] = window.KNSim.worldToScreen(SIM, w, h, bin.x2, bin.y2);
        const r2 = Math.max(14, starVisualR(bin.M2, bin.Q2, bin.a2, bin.type, bin.R_star2) + 4);
        const [c1x, c1y] = window.KNSim.worldToScreen(SIM, w, h, bin.x1, bin.y1);
        const r1 = Math.max(14, starVisualR(SIM.params.M, SIM.params.Q, SIM.params.a, SIM.params.type, SIM.params.R_star) + 4);
        if (Math.hypot(sx - c2x, sy - c2y) <= r2 || Math.hypot(sx - c1x, sy - c1y) <= r1
            || (recent && lastDown.kind === 'companion')) {
          const vc = window.KNSim.circularizeBinary(SIM);
          setPlaying(true);   // double-click → resume play
          window.KNSim.logEv(SIM, 'good', trp(
            'binary → circular orbit · v_rel={v} c · GR inspiral active',
            { v: vc.toFixed(3) }));
          force();
          return;
        }
      }
      // Otherwise the nearest orbiting body (cloud particles are a population, not
      // individually circularizable).
      let best = null, bestD = 22;
      for (const b of SIM.bodies) {
        if (b.state !== 'orbit' || b._cloud) continue;
        const [bx, by] = window.KNSim.worldToScreen(SIM, w, h, b.x, b.y);
        const d = Math.hypot(bx - sx, by - sy);
        if (d < bestD) { bestD = d; best = b; }
      }
      if (!best && recent && lastDown.kind === 'body') {
        best = SIM.bodies.find((b) => b.id === lastDown.bodyId && b.state === 'orbit') || null;
      }
      if (best) {
        const vc = window.KNSim.circularizeBody(SIM, best);
        setPlaying(true);   // double-click → resume play
        SIM.selectedId = best.id;
        window.KNSim.logEv(SIM, 'good', trp(
          '{name} → stable periodic orbit · |v|={v} c (direction kept)',
          { name: best.name, v: vc.toFixed(3) }));
        force();
      }
    }

    function onClick(e) {
      if (suppressClick || SIM.placement || SIM.aiming) return;
      const { sx, sy, w, h } = clientToCanvas(e);
      // Skip cloud members: they are tracers of a structure, not individually selectable
      // (operating the swarm is done by grabbing/double-clicking it as a whole).
      let best = null, bestD = 22;
      for (const b of SIM.bodies) {
        if (b.state !== 'orbit' || b._cloud) continue;
        const [bx, by] = window.KNSim.worldToScreen(SIM, w, h, b.x, b.y);
        const d = Math.hypot(bx - sx, by - sy);
        if (d < bestD) { bestD = d; best = b; }
      }
      if (best) { SIM.selectedId = best.id; force(); }
    }

    function onWheel(e) {
      e.preventDefault();
      const k = e.deltaY < 0 ? 1.1 : 0.9;
      SIM.view.scale = Math.min(window.KNphysics.VIEW_SCALE_MAX, Math.max(window.KNphysics.VIEW_SCALE_MIN, SIM.view.scale * k));
      SIM.view.userZoomed = true;   // manual zoom wins over resize auto-fit
    }

    function onCtxMenu(e) { if (use3D) e.preventDefault(); }   // right-drag = orbit

    c.addEventListener('mousedown', onDown);
    c.addEventListener('click', onClick);
    c.addEventListener('dblclick', onDblClick);
    c.addEventListener('wheel', onWheel, { passive: false });
    c.addEventListener('contextmenu', onCtxMenu);
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
    return () => {
      clearTimeout(longPressTimer);
      c.removeEventListener('mousedown', onDown);
      c.removeEventListener('click', onClick);
      c.removeEventListener('dblclick', onDblClick);
      c.removeEventListener('wheel', onWheel);
      c.removeEventListener('contextmenu', onCtxMenu);
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
    };
  }, [use3D]);

  // animation loop
  useE(() => {
    const c = canvasRef.current;
    if (!c) return;
    let raf, last = performance.now(), frame = 0;
    function loop(now) {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      // Auto-pause while the user is placing or aiming a body/companion, then
      // resume the instant they commit (drag-launch / double-click clears these).
      // A manual pause (playing=false) still overrides and stays paused.
      // Placing a body/companion pauses the sim; so does a long-press reposition
      // (SIM.moving gives an instant freeze, and the long-press also flips playing
      // off so it STAYS paused after release — resume only via play/space).
      // Slingshot-aiming and double-click leave it playing.
      SIM.paused = !playing || !!SIM.placement || !!SIM.moving;
      SIM.timescale = timescale;
      window.KNSim.step(SIM, dt);

      // Demo pacing: the showcased event just fired — drop to slow-motion so
      // the aftermath (merger transient, tidal debris) plays at watchable speed.
      const post = window.KNSim.pacePoll ? window.KNSim.pacePoll(SIM) : null;
      if (post != null) setTimescale(post);

      // Viewport/device resize → re-frame an auto-fitted scene, unless the
      // user has taken zoom control since the last fit.
      const live = use3D ? canvas3dRef.current : c;
      if (live) {
        const vw = live.clientWidth, vh = live.clientHeight;
        if (SIM._fitW !== vw || SIM._fitH !== vh) {
          if (SIM._fitW !== undefined && SIM._autoFit && !SIM.view.userZoomed) SIM._pendingFit = true;
          SIM._fitW = vw; SIM._fitH = vh;
        }
      }

      // draw — WebGL 3D scene, or the Canvas2D top-down fallback
      SIM.view.mode3d = use3D;
      if (use3D && window.KNRender3D.renderer) {
        const c3 = canvas3dRef.current;
        if (c3) window.KNRender3D.render(SIM, c3.clientWidth, c3.clientHeight);
      } else {
        const ctx = c.getContext('2d');
        const dpr = window.devicePixelRatio || 1;
        const cssW = c.clientWidth, cssH = c.clientHeight;
        if (c.width !== cssW * dpr || c.height !== cssH * dpr) {
          c.width = cssW * dpr; c.height = cssH * dpr;
        }
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        window.KNSim.render(SIM, ctx, cssW, cssH);
        window.KNSim.renderInteraction(SIM, ctx, cssW, cssH);
      }

      // throttle React re-render to ~15 Hz for telemetry
      frame++;
      if (frame % 4 === 0) force();
      raf = requestAnimationFrame(loop);
    }
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [playing, timescale, use3D]);

  // keyboard
  useE(() => {
    function onKey(e) {
      if (e.key === ' ') { setPlaying((p) => !p); e.preventDefault(); }
      if (e.key === 'Escape') {
        if (SIM.placement) { SIM.placement = null; window.KNSim.logEv(SIM, 'warn', tr('placement cancelled', '已取消放置')); force(); }
        else if (SIM.aiming) {
          if (SIM.aiming.kind === 'companion') {
            // If user never customised velocity & companion still on default, remove it.
            if (!SIM.aiming.isAiming) {
              window.KNSim.removeCompanion(SIM);
              window.KNSim.logEv(SIM, 'warn', tr('companion placement cancelled', '已取消伴星放置'));
            } else {
              window.KNSim.logEv(SIM, 'warn', tr('aim cancelled · companion kept at default v_circ', '已取消瞄準 · 伴星保留預設 v_circ'));
            }
          } else {
            // remove the un-launched body if velocity never set
            const body = SIM.bodies.find((b) => b.id === SIM.aiming.bodyId);
            if (body && !SIM.aiming.isAiming && body.vx === 0 && body.vy === 0) {
              SIM.bodies = SIM.bodies.filter((b) => b.id !== body.id);
            }
            window.KNSim.logEv(SIM, 'warn', tr('aim cancelled', '已取消瞄準'));
          }
          SIM.aiming = null;
          force();
        }
      }
      if (e.key === 'r' || e.key === 'R') {
        SIM.bodies = []; SIM.selectedId = null; SIM.events = []; SIM.t = 0;
        SIM.placement = null; SIM.aiming = null; SIM.moving = null;
        if (SIM.binary) SIM.binary.held = false;
        force();
      }
      // Cycle the black-hole mass regime (stellar → intermediate → supermassive),
      // adjusting the BH mass band and the scale of the interactive Object Library.
      // Shift+B steps backward.
      if (e.key === 'b' || e.key === 'B') {
        window.KNSim.cycleBHRegime(SIM, e.shiftKey ? -1 : 1);
        force();
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const phys = window.KNphysics;
  const cls = phys.classify(SIM.params.M, SIM.params.Q, SIM.params.a, SIM.params.type);

  const layerItems = [
    ['showHorizon',   tr('HORIZON', '視界')],
    ['showErgo',      tr('ERGO', '動圈')],
    ['showISCO',      tr('ISCO', 'ISCO')],
    ['showPhoton',    tr('PHOTON', '光子')],
    ['showDragField', tr('DRAG', '拖曳')],
    ['showGW',        tr('GW', '重力波')],
    ['showLensing',   tr('LENS', '透鏡')],
    ['showOrbits',    tr('TRAILS', '軌跡')],
    ['showTidal',     tr('TIDAL', '潮汐')],
    ['showLabels',    tr('LABELS', '標籤')],
  ];
  const activeLayers = layerItems.reduce((n, [k]) => n + (SIM.flags[k] ? 1 : 0), 0);
  const activeScopes = winMgr.registry.reduce((n, w) => n + (winMgr.open[w.id] ? 1 : 0), 0);

  return (
    <div className={`app${leftOpen ? ' left-open' : ''}${rightOpen ? ' right-open' : ''}`}>
      <div className="topbar">
        <div className="kn-brand">
          <img src="/logos/icon-192.png" alt="" width="24" height="24" />
          <span className="kn-brand-name"><strong>ASTRO ELF</strong><span className="kn-brand-suffix">{tr('BLACK HOLE LAB', '黑洞實驗室')}</span></span>
        </div>
        <div className="topbar-panels" role="group" aria-label={tr('Panels', '面板')}>
          <button className={`kn-chrome-btn${leftOpen ? ' on' : ''}`} onClick={toggleLeft} aria-pressed={leftOpen}>
            {tr('CONTROLS', '控制')}
          </button>
          <button className={`kn-chrome-btn${rightOpen ? ' on' : ''}`} onClick={toggleRight} aria-pressed={rightOpen}>
            {tr('INSPECTOR', '檢視')}
          </button>
        </div>
        <div className="topbar-actions">
          <nav className="kn-pagenav" aria-label={tr('Pages', '頁面導覽')}>
            <a className="kn-navbtn" href="library.html" title={tr('Library', '圖書館')} aria-label={tr('Library', '圖書館')}><KNIconBook /></a>
            <a className="kn-navbtn" href="scientists.html" title={tr('Talk with Scientists', '科學家')} aria-label={tr('Scientists', '科學家')}><KNIconScientist /></a>
          </nav>
          <button className={`kn-chrome-btn kn-about-btn${aboutOpen ? ' on' : ''}`}
            title={tr('About Astro Elf', '關於 Astro Elf')} aria-label={tr('About', '關於')}
            onClick={() => setAboutOpen((v) => !v)}>ⓘ</button>
          <LangToggle force={force} />
        </div>
      </div>

      {leftOpen && <LeftPanel sim={SIM} force={force} />}

      <div className="viewport"
        onMouseDown={() => { if (openMenu) setOpenMenu(null); }}
        style={{ cursor: SIM.placement ? 'crosshair' : SIM.moving ? 'move' : (SIM.aiming && !SIM.aiming.isAiming) ? 'grab' : 'default' }}>
        <canvas ref={canvasRef} style={{ display: use3D ? 'none' : 'block' }} />
        <canvas ref={canvas3dRef} style={{ display: use3D ? 'block' : 'none' }} />
        <div className="overlay-tl">
          <div className="frame-id">{use3D
            ? tr('3D · equatorial plane z = 0 · spin axis +z', '3D · 赤道面 z = 0 · 自轉軸 +z')
            : tr('Equatorial slice · θ = π/2', '赤道切面 · θ = π/2')}</div>
          <div className="frame-coord">{tr('scale', '比例')}: 1 px = {(1 / SIM.view.scale).toFixed(3)} M · {use3D
            ? tr('drag to pan · right-drag to orbit · scroll to zoom', '拖曳平移 · 右鍵拖曳旋轉視角 · 滾輪縮放')
            : tr('drag to pan · scroll to zoom', '拖曳平移 · 滾輪縮放')}</div>
          {SIM.placement && (
            <div className="frame-coord" style={{color: SIM.placement.item.isCompanion ? 'oklch(0.82 0.14 295)' : 'var(--amber)'}}>
              ● {tr('PLACEMENT', '放置')} · {SIM.placement.item.name} · {tr('ESC to cancel', 'ESC 取消')}
            </div>
          )}
          {SIM.aiming && !SIM.aiming.isAiming && (
            <div className="frame-coord" style={{color: SIM.aiming.kind === 'companion' ? 'oklch(0.82 0.14 295)' : 'var(--amber)'}}>
              ● {tr('AIM', '瞄準')} · {SIM.aiming.kind === 'companion' ? tr('drag from companion to override v_circ', '從伴星拖曳以覆寫 v_circ') : tr('drag from body to launch', '從天體拖曳以發射')} · {tr('ESC to cancel', 'ESC 取消')}
            </div>
          )}
          {SIM.aiming && SIM.aiming.isAiming && (
            <div className="frame-coord" style={{color: SIM.aiming.kind === 'companion' ? 'oklch(0.82 0.14 295)' : 'var(--amber)'}}>
              ● {tr('AIMING… release to commit v₀', '瞄準中… 放開以送出 v₀')}
            </div>
          )}
        </div>
        <div className="overlay-tr">
          <div className="chip">{tr('CLASS', '類別')} · <b>{cls.name}</b></div>
          {SIM.params.type === 'bh' && phys.BH_REGIMES[SIM.bhRegime || 'stellar'] && (
            <div className="chip">{tr('SCALE', '尺度')} · <b>{tr(phys.BH_REGIMES[SIM.bhRegime || 'stellar'].label_en, phys.BH_REGIMES[SIM.bhRegime || 'stellar'].label_zh)}</b> · <span style={{color:'var(--fg-3)'}}>{tr('B to cycle', 'B 切換')}</span></div>
          )}
          <div className="chip">M=<b>{phys.fmtSolarMass(SIM.params.Msun || 0)}</b>M⊙ · Q=<b>{SIM.params.Q.toFixed(2)}</b> · a=<b>{SIM.params.a.toFixed(2)}</b>
            {SIM.params.type && SIM.params.type !== 'bh' && <> · R★=<b>{(SIM.params.R_star || 3).toFixed(2)}</b></>}
          </div>
        </div>
        <div className="overlay-bl" onMouseDown={(e) => e.stopPropagation()}>
          <div className="obl-row">
            <div className="kn-pop-wrap">
              <button className={`kn-pop-trigger${openMenu === 'layers' ? ' on' : ''}`}
                aria-expanded={openMenu === 'layers'}
                onClick={() => setOpenMenu((m) => m === 'layers' ? null : 'layers')}>
                {tr('LAYERS', '圖層')} <span className="kn-pop-cnt">{activeLayers}/{layerItems.length}</span>
              </button>
              {openMenu === 'layers' && (
                <div className="kn-pop-menu" role="menu" aria-label={tr('Display layers', '顯示圖層')}>
                  <div className="kn-pop-grid view-toggles">
                    {layerItems.map(([k, lbl]) => (
                      <ToggleBtn key={k} label={lbl} k={k} sim={SIM} force={force} />
                    ))}
                  </div>
                </div>
              )}
            </div>
            <div className="kn-pop-wrap">
              <button className={`kn-pop-trigger${openMenu === 'scopes' ? ' on' : ''}`}
                aria-expanded={openMenu === 'scopes'}
                onClick={() => setOpenMenu((m) => m === 'scopes' ? null : 'scopes')}>
                {tr('SCOPES', '儀表')} <span className="kn-pop-cnt">{activeScopes}/{winMgr.registry.length}</span>
              </button>
              {openMenu === 'scopes' && (
                <div className="kn-pop-menu" role="menu" aria-label={tr('Floating scopes', '浮動儀表')}>
                  <div className="kn-pop-grid view-toggles">
                    {winMgr.registry.map((w) => (
                      <button key={w.id} className={winMgr.open[w.id] ? 'on' : ''}
                        aria-pressed={winMgr.open[w.id]}
                        onClick={() => winMgr.toggle(w.id)}>
                        <span className="sw" />{tr(w.en, w.zh)}
                      </button>
                    ))}
                    <button className="wd-reset" title={tr('Tile windows into the corners', '將視窗排列到角落')}
                      onClick={() => { winMgr.reset(); setOpenMenu(null); }}>
                      {tr('TILE ALL', '排列全部')}
                    </button>
                  </div>
                </div>
              )}
            </div>
            <FrameLock sim={SIM} force={force} />
          </div>
        </div>
        <div className="overlay-br">
          <div className="view-zoom" role="group" aria-label={tr('Zoom', '縮放')}>
            {use3D && window.KNRender3D.isTilted() && (
              <button title={tr('Reset to top-down view', '回到垂直俯視')}
                onClick={() => { window.KNRender3D.resetView(); force(); }}>⊙</button>
            )}
            <button title={tr('Zoom in', '放大')} onClick={() => { SIM.view.scale = Math.min(window.KNphysics.VIEW_SCALE_MAX, SIM.view.scale * 1.25); SIM.view.userZoomed = true; force(); }}>+</button>
            <button title={tr('Fit body to view', '符合天體尺度')} onClick={() => { window.KNSim.fitView(SIM); force(); }}>⤢</button>
            <button title={tr('Zoom out', '縮小')} onClick={() => { SIM.view.scale = Math.max(window.KNphysics.VIEW_SCALE_MIN, SIM.view.scale * 0.8); SIM.view.userZoomed = true; force(); }}>−</button>
          </div>
          <div>
            <button className="kn-rendermode" title={r3dReady
                ? tr('Toggle 3D / 2D renderer', '切換 3D / 2D 繪製')
                : tr('3D renderer not available', '3D 繪製尚未就緒')}
              onClick={toggleMode3d} disabled={!r3dReady}>
              {tr('RENDER', '繪製')} · {use3D ? 'WEBGL-3D' : 'CANVAS2D'}
            </button>
            {' '}· {Math.round(SIM.view.scale)}px/M
          </div>
        </div>

        {/* Floating windows — visibility owned by the central window manager
            (the SCOPES menu in overlay-bl), not by each window's own terms.
            Each is draggable, resizable and viewport-clamped (drag-move.js). */}
        {winMgr.open.tidal && <TidalMicroscope sim={SIM} force={force} onClose={() => winMgr.setOpen('tidal', false)} />}
        {winMgr.open.mhd && <MHDMonitor sim={SIM} force={force} onClose={() => winMgr.setOpen('mhd', false)} />}

        {/* Gravity well + GW strain, overlapping at the system centre of mass
            with a draggable wipe divider between them. */}
        {winMgr.open.field && <FieldScope sim={SIM} onClose={() => winMgr.setOpen('field', false)} />}

        {/* Gravitational-lensing observer view. Ray tracing is heavier than the
            other scopes, so it defaults closed; opening it is now a dock choice,
            independent of the LENS main-canvas overlay. Renders off-thread via
            window.KNLensing; does not touch the main canvas. */}
        {winMgr.open.observer && <ObserverView sim={SIM} force={force} onClose={() => winMgr.setOpen('observer', false)} />}
      </div>

      {rightOpen && <RightPanel sim={SIM} force={force} />}

      <BottomStrip sim={SIM} force={force}
        playing={playing} setPlaying={setPlaying}
        timescale={timescale} setTimescale={setTimescale} />

      {aboutOpen && (
        <div className="kn-about-backdrop" onClick={() => setAboutOpen(false)}>
          <div className="kn-about-modal" role="dialog" aria-modal="true" aria-label={tr('About Astro Elf', '關於 Astro Elf')}
            onClick={(e) => e.stopPropagation()}>
            <div className="kn-about-head">
              <span>{tr('ABOUT ASTRO ELF', '關於 ASTRO ELF')}</span>
              <button className="kn-chrome-btn" onClick={() => setAboutOpen(false)} aria-label={tr('Close', '關閉')}>✕</button>
            </div>
            <AboutMe />
          </div>
        </div>
      )}
    </div>
  );
}

// Reference-frame switch: lock the camera to m1 / m2 / barycenter, or free pan.
function FrameLock({ sim, force }) {
  const cur = sim.view.frame || 'free';
  const hasBin = !!(sim.binary && sim.binary.enabled);
  const opts = [
    ['free', tr('FREE', '自由'), true],
    ['m1', 'M1', true],
    ['m2', 'M2', hasBin],
    ['com', 'COM', hasBin],
  ];
  return (
    <div className="view-toggles frame-lock">
      <span className="vt-label">{tr('FRAME', '座標系')}</span>
      {opts.map(([k, lbl, on]) => (
        <button key={k} className={cur === k ? 'on' : ''} disabled={!on}
          title={on ? trp('lock camera to {lbl}', { lbl }) : tr('place a companion first', '請先放置伴星')}
          onClick={() => { sim.view.frame = k; force(); }}>
          {lbl}
        </button>
      ))}
    </div>
  );
}

// Central dock for the floating viewport windows (tidal / MHD / field /
// observer): one bar to show/hide each and to re-tile them into the corners.
// Reuses the .view-toggles chrome so it reads as part of the same overlay. Each
// chip toggles its window; "bring to front" is a click on the window itself (or
// the TILE button, which raises + arranges all open windows at once).
function WindowDock({ mgr }) {
  return (
    <div className="view-toggles win-dock" role="group" aria-label={tr('Windows', '視窗')}>
      <span className="vt-label">{tr('WINDOWS', '視窗')}</span>
      {mgr.registry.map((w) => (
        <button key={w.id} className={mgr.open[w.id] ? 'on' : ''}
          aria-pressed={mgr.open[w.id]}
          title={mgr.open[w.id] ? tr('Hide window', '隱藏視窗') : tr('Show window', '顯示視窗')}
          onClick={() => mgr.toggle(w.id)}>
          <span className="sw" />{tr(w.en, w.zh)}
        </button>
      ))}
      <button className="wd-reset" title={tr('Tile windows into the corners', '將視窗排列到角落')}
        onClick={mgr.reset}>{tr('TILE', '排列')}</button>
    </div>
  );
}

// Inline cross-page nav icons (stroke, currentColor; sized by .kn-navbtn svg).
// Top-level consts are shared across the Babel scripts, so the mobile root
// reuses these too. Each page links to the OTHER two pages as icons.
const KNIconLab = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M9.5 3h5" />
    <path d="M10 3v5.3L5.4 18a1.6 1.6 0 0 0 1.45 2.3h10.3A1.6 1.6 0 0 0 18.6 18L14 8.3V3" />
    <path d="M7.6 14.5h8.8" />
  </svg>
);
const KNIconBook = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 6.4C12 6.4 9.8 4.6 4.6 4.6V16.6C9.8 16.6 12 18.4 12 18.4" />
    <path d="M12 6.4C12 6.4 14.2 4.6 19.4 4.6V16.6C14.2 16.6 12 18.4 12 18.4" />
  </svg>
);
const KNIconScientist = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <circle cx="12" cy="8" r="3.3" />
    <path d="M5.6 20a6.4 6.4 0 0 1 12.8 0" />
  </svg>
);

// Language dropdown (8 locales). Shared cross-page style (.kn-langsel) lives
// in page-nav.css. Defined once here and reused by the mobile root too.
function LangToggle({ force }) {
  const lang = window.KNi18n.lang;
  return (
    <select className="kn-langsel" aria-label="language" value={lang}
      onChange={(e) => { window.KNi18n.setLang(e.target.value); force(); }}>
      {window.KNi18n.LANGS.map((l) => (
        <option key={l.code} value={l.code}>{l.name}</option>
      ))}
    </select>
  );
}

function ToggleBtn({ label, k, sim, force }) {
  const on = sim.flags[k];
  return (
    <button className={on ? 'on' : ''}
      onClick={() => { sim.flags[k] = !sim.flags[k]; force(); }}>
      <span className="sw" />{label}
    </button>
  );
}

window.App = App;
