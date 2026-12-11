/**
 * Client half of the rainbow-typewriter bundle.
 *
 * DSH 的聊天正文没有可包裹的插槽，唯一受支持的切口是替换 `conversation.chat.node`
 * 的 `assistant-step` 渲染器：本模块接管 Assistant 那条消息的渲染，逐字显现正文，
 * 并在每个新字符出现的位置喷出彩色粒子。
 *
 * 约束（见 dsh-doc/references/practices.md）：
 * - 只 `require('react')`，不加载任何 Harness Client 包；Markdown 渲染由本文件自带。
 * - 颜色只用 `--dsw-alias-*` 主题变量。
 * - 渲染异常由 RenderGuard 兜底，避免整条 slot 变空导致消息消失。
 */
window.__ModuleLoader__.load({
  id: 'rainbow-typewriter',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    const NS = 'rainbow-typewriter';
    const TICK_MS = 24;
    const MAX_ANIMATED_CHARS = 9000;
    const MAX_PARTICLES = 320;
    // 粒子画布单边像素上限：长回复的画布会跟着正文长高，超过浏览器的画布尺寸上限
    // 后整张画布会被丢弃（粒子直接消失），所以 resize 时按它回退像素比。
    const CANVAS_MAX_SIDE = 8192;
    // 文字传输 token 的两段时间：先沿线飞到位，再垂直「落」到文字位置。
    // 落点预判要用它们，所以单独提成常量，别在 emit 里写死。
    const FLOW_FLIGHT = 300;
    const FLOW_DROP = 220;
    // 落点预判的时长口径：token 在途（飞行+下落）之外再多给一点余量，
    // 实测 520ms 仍偏后，按 650ms 提前量计算。
    const FLOW_LEAD_MS = 650;
    // 设置页「预览」用的示例正文：覆盖标题、段落、加粗、列表、引用与代码块。
    // 长度控制在 400 字上下：预览默认按 40 字/秒 播放，十秒左右能看完一轮，
    // 又不至于因为篇幅太长让人以为卡住。
    const PREVIEW_TEXT = [
      '## 彩虹打字机 · 效果预览',
      '',
      '这段文字用来在设置页里实际播放一次打字机与粒子效果：正文逐字出现，每个新字符的位置迸出彩色粒子，**加粗**、*斜体*、`行内代码` 都不该打断节奏。',
      '',
      '- 列表项一：标点处同样有粒子；',
      '- 列表项二：换行时落点连续，不跳到行首。',
      '',
      '> 引用块也会逐字显现。',
      '',
      '```js',
      "const preview = 'typewriter';",
      '```',
    ].join('\n');
    // 粒子上限随设置里的「粒子数量」放大，避免调多后被 320 的硬上限截断。
    let sparkCap = MAX_PARTICLES;
    const HUES = [0, 28, 48, 92, 152, 192, 222, 268, 304, 332];
    const MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace';

    function prefersReducedMotion() {
      try {
        return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      } catch {
        return false;
      }
    }

    /* ------------------------------------------------------------------ *
     * 设置：保存在本机 localStorage，设置页与聊天渲染共享同一个订阅源，
     * 所以改开关不需要刷新页面。
     * ------------------------------------------------------------------ */

    const SETTINGS_KEY = 'rainbow-typewriter:settings';
    const SETTINGS_DEFAULTS = {
      typewriter: true,
      particles: true,
      particleCount: 10,
      reasoning: true,
      petLink: false,
      // 是否由用户亲手拨过联动开关。改名后旧键迁移过来的设置没有这个标记，
      // 因此「装了宠物但没动过开关」会被重新自动打开一次。
      petLinkTouched: false,
      speedControl: false,
      speedCps: 24,
      flowRainbow: true,
      flowHue: 200,
      flowWidth: 6,
      flowOpacity: 40,
      rainbowText: false,
      // 默认开启：系统开了「减少动画」时也照常播放，避免「只有彩虹文字、没有粒子和打字机」。
      // 想尊重系统无障碍设置的用户可以在设置里关掉这一项。
      forceMotion: true,
      // 用户是否亲手拨过「忽略系统减少动画」。默认开启后，旧安装里可能存着 false，
      // 只有真正拨过这一项才沿用存储值，否则回到新默认，避免老用户被旧值挡住。
      forceMotionTouched: false,
    };
    const SPEED_MIN = 4;
    const SPEED_MAX = 200;
    // 联动线条的可调范围；宽度/色相按整数存，不透明度按百分比存（下限 35，避免淡到看不见）。
    const FLOW_WIDTH_MIN = 1;
    const FLOW_WIDTH_MAX = 14;
    const FLOW_OPACITY_MIN = 35;
    const FLOW_OPACITY_MAX = 100;
    // 每个字符喷出的粒子数：默认 10，密度明显高于旧版（旧版每字 2–4 个）。
    // 外扩画布仍以 3 为基准计算，保证默认密度在边缘也不被裁切。
    const PARTICLE_MIN = 1;
    const PARTICLE_MAX = 20;
    const PARTICLE_DEFAULT = 10;
    const PARTICLE_PAD_BASE = 3;
    const NUMERIC_BOUNDS = {
      speedCps: [SPEED_MIN, SPEED_MAX],
      flowHue: [0, 360],
      flowWidth: [FLOW_WIDTH_MIN, FLOW_WIDTH_MAX],
      flowOpacity: [FLOW_OPACITY_MIN, FLOW_OPACITY_MAX],
      particleCount: [PARTICLE_MIN, PARTICLE_MAX],
    };

    function readSettings() {
      const next = { ...SETTINGS_DEFAULTS };
      try {
        // 包名从 magic-typewriter 改成 rainbow-typewriter 后，把旧键里的偏好搬一次。
        if (!window.localStorage.getItem(SETTINGS_KEY)) {
          const legacy = window.localStorage.getItem('magic-typewriter:settings');
          if (legacy) {
            window.localStorage.setItem(SETTINGS_KEY, legacy);
            window.localStorage.removeItem('magic-typewriter:settings');
          }
        }
        const raw = window.localStorage.getItem(SETTINGS_KEY);
        if (!raw) return next;
        const parsed = JSON.parse(raw);
        for (const key of Object.keys(SETTINGS_DEFAULTS)) {
          if (typeof parsed[key] === 'boolean') next[key] = parsed[key];
        }
        // 旧格式没有 petLinkTouched：若旧值明确存过 petLink=false，说明用户可能主动关过，
        // 但改名迁移不该让联动永久失效——只在用户真正拨过开关后才算「表过态」。
        if (typeof parsed.petLinkTouched === 'boolean') next.petLinkTouched = parsed.petLinkTouched;
        // forceMotion 默认改成开启：旧安装没存过 touched 标记时，一律回到新默认 true。
        if (typeof parsed.forceMotionTouched === 'boolean') next.forceMotionTouched = parsed.forceMotionTouched;
        if (next.forceMotionTouched !== true) next.forceMotion = true;
        for (const [key, [min, max]] of Object.entries(NUMERIC_BOUNDS)) {
          if (typeof parsed[key] === 'number' && Number.isFinite(parsed[key])) {
            next[key] = Math.min(max, Math.max(min, Math.round(parsed[key])));
          }
        }
      } catch {
        /* 存储损坏时退回默认值 */
      }
      return next;
    }

    let settingsState = readSettings();
    const settingsListeners = new Set();

    function subscribeSettings(listener) {
      settingsListeners.add(listener);
      return () => {
        settingsListeners.delete(listener);
      };
    }

    function updateSettings(patch) {
      // 拨动「忽略系统减少动画」即视为用户表态，之后不再被新默认值覆盖。
      if (patch && Object.prototype.hasOwnProperty.call(patch, 'forceMotion')) {
        patch = { ...patch, forceMotionTouched: true };
      }
      settingsState = { ...settingsState, ...patch };
      try {
        window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(settingsState));
      } catch {
        /* 写入失败只影响持久化，不影响本次会话 */
      }
      for (const listener of Array.from(settingsListeners)) {
        try {
          listener(settingsState);
        } catch {
          /* 单个订阅者失败不影响其它订阅者 */
        }
      }
    }

    function useSettings() {
      const [value, setValue] = React.useState(settingsState);
      React.useEffect(() => {
        setValue(settingsState);
        return subscribeSettings(setValue);
      }, []);
      return value;
    }

    /**
     * 清除本插件写在本机浏览器里的全部偏好：当前键、改名前的旧键都删掉，
     * 内存状态回到默认值（不写回 localStorage，所以下次启动仍是干净的默认值）。
     */
    function clearSettingsCache() {
      for (const key of [SETTINGS_KEY, 'magic-typewriter:settings']) {
        try {
          window.localStorage.removeItem(key);
        } catch {
          /* 存储不可用时忽略，内存状态照样复位 */
        }
      }
      settingsState = { ...SETTINGS_DEFAULTS };
      for (const listener of Array.from(settingsListeners)) {
        try {
          listener(settingsState);
        } catch {
          /* 单个订阅者失败不影响其它订阅者 */
        }
      }
      petLog('settings cache cleared');
    }

    /* ------------------------------------------------------------------ *
     * DSH-PET 联动。
     *
     * 探测：宠物客户端半边 provide 只读服务 `petApi7340`（getState / pose /
     * progress / menuEvents），拿不到就是没装或版本太老。位置取 `pose(id)` 的
     * 归一化中心坐标（多只宠物逐个取）。
     * 动作：宠物没有「外部直接点播」的通道，但宿主提供外部工作状态槽
     * `POST /dsh-pet-7340/work-status`（state = `working` 时播「工作状态-忙碌点按」），
     * `DELETE` 回到空闲。外部槽与会话一起排优先级
     * （waiting > error > working > thinking > result > success），所以它只在没有更高
     * 优先级状态时生效，不会抢走「等你确认」这类提示。
     * ------------------------------------------------------------------ */

    const PET_STATUS_URL = '/dsh-pet-7340/work-status';
    const PET_BUSY_REFRESH_MS = 20000;
    const PET_RELEASE_DELAY_MS = 500;
    let petProbe = null;
    let petBusyCount = 0;
    let petBusyTimer = null;
    let petReleaseTimer = null;
    let petTask = '正在输出回复';
    let petLogged = 0;

    function petLog(message) {
      try {
        // error 级别：渲染端只把 warn/error 转发进宿主日志，info 会被丢掉。
        console.error('[rainbow-typewriter] ' + message);
      } catch {
        /* console 不可用时忽略 */
      }
    }

    /**
     * 宠物路由的浏览器侧地址：文档基准目录 + 路由段。
     * dsh 注入 `<base href="./">`，反向代理 / 应用网关把 UI 挂在子路径下时，缺的就是这段前缀。
     * 逻辑与 dsh-pet 自己的 `routePathOf` 一致（非 http(s) 基准按无前缀处理）。
     */
    function petRouteBase() {
      try {
        const url = new URL(document.baseURI);
        if (url.protocol !== 'http:' && url.protocol !== 'https:') return PET_STATUS_URL;
        const prefix = url.pathname.replace(/\/+$/, '');
        return prefix + PET_STATUS_URL;
      } catch {
        return PET_STATUS_URL;
      }
    }

    function petRoute(suffix) {
      const base = petRouteBase();
      return base.slice(0, base.length - '/work-status'.length) + suffix;
    }

    // 服务探测之外再加一层 HTTP 探测：客户端半边没被加载（或版本差异）时，
    // 只要宠物路由还在就仍算「已安装」，开关可用、动作能生效。
    let petHttp = null;

    function probePetHttp() {
      try {
        fetch(petRoute('/config'), { cache: 'no-store' })
          .then((response) => {
            petHttp = response.ok;
            petLog('pet /config → HTTP ' + response.status);
          })
          .catch((error) => {
            petHttp = false;
            petLog('pet /config failed: ' + (error && error.message ? error.message : String(error)));
          });
      } catch {
        petHttp = false;
      }
    }

    function petService() {
      try {
        return petProbe ? petProbe() : undefined;
      } catch {
        return undefined;
      }
    }

    function petAvailable() {
      const api = petService();
      if (api && typeof api.pose === 'function') return true;
      return petHttp === true;
    }

    /**
     * 用户是否亲手拨过联动开关。
     *
     * 只看 `petLinkTouched`：改名时旧键迁移过来的设置里没有这个标记，
     * 否则「装过宠物、但一直没动过开关」会被当成「用户主动关掉了联动」，
     * 自动开启再也不会发生——这正是改名后联动消失的原因。
     */
    function petLinkExplicit() {
      try {
        const raw = window.localStorage.getItem(SETTINGS_KEY);
        if (!raw) return false;
        const parsed = JSON.parse(raw);
        return parsed.petLinkTouched === true;
      } catch {
        return false;
      }
    }

    /** 已挂载宠物 id 列表：优先读 petApi7340.getState().pets，拿不到就退回 ['main']。 */
    function petIds() {
      const api = petService();
      if (!api || typeof api.pose !== 'function') return [];
      const ids = [];
      if (typeof api.getState === 'function') {
        try {
          const snapshot = api.getState();
          if (snapshot && snapshot.pets && typeof snapshot.pets === 'object') {
            for (const id of Object.keys(snapshot.pets)) {
              if (typeof id === 'string' && id !== '') ids.push(id);
            }
          }
        } catch {
          /* 快照不可读时继续用 main 兜底 */
        }
      }
      if (ids.length === 0) ids.push('main');
      return ids;
    }

    /**
     * 所有已启用宠物的屏幕坐标（归一化坐标 × 视口）。
     * 多只宠物同时在场时，文字包会按顺序轮流从每一只出发，线条自然平分。
     */
    function petPoints() {
      const points = [];
      const api = petService();
      if (api && typeof api.pose === 'function') {
        for (const id of petIds()) {
          let pose = null;
          try {
            pose = api.pose(id);
          } catch {
            pose = null;
          }
          if (!pose || typeof pose.x !== 'number' || typeof pose.y !== 'number') continue;
          points.push({ id, x: pose.x * window.innerWidth, y: pose.y * window.innerHeight });
        }
      }
      return points;
    }

    let petCursor = 0;

    /** 轮流取下一只宠物的位置；没有可用宠物时返回 null。 */
    function nextPetPoint() {
      const points = petPoints();
      if (points.length === 0) return null;
      const point = points[petCursor % points.length];
      petCursor = (petCursor + 1) % points.length;
      return point;
    }

    function petPoint() {
      const points = petPoints();
      return points.length > 0 ? points[0] : null;
    }

    function petWriteWork(state) {
      try {
        const request =
          state === null
            ? { method: 'DELETE' }
            : {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ state, task: petTask }),
              };
        fetch(petRouteBase(), request)
          .then((response) => {
            if (!response.ok && petLogged < 3) {
              petLogged += 1;
              petLog('work-status ' + (state === null ? 'DELETE' : 'POST ' + state) + ' → HTTP ' + response.status);
            }
          })
          .catch((error) => {
            if (petLogged < 3) {
              petLogged += 1;
              petLog('work-status request failed: ' + (error && error.message ? error.message : String(error)));
            }
          });
      } catch {
        /* 路由不可用（宠物被禁用 / 旧版本）时静默降级 */
      }
    }

    function acquirePetBusy() {
      if (petReleaseTimer !== null) {
        window.clearTimeout(petReleaseTimer);
        petReleaseTimer = null;
      }
      petBusyCount += 1;
      if (petBusyCount !== 1) return;
      petWriteWork('working');
      petBusyTimer = window.setInterval(() => petWriteWork('working'), PET_BUSY_REFRESH_MS);
    }

    function releasePetBusy() {
      petBusyCount = Math.max(0, petBusyCount - 1);
      if (petBusyCount > 0) return;
      if (petBusyTimer !== null) {
        window.clearInterval(petBusyTimer);
        petBusyTimer = null;
      }
      // 流式输出在块与块之间有短暂停顿：延迟复位，避免状态在 working / 空闲之间抖动。
      if (petReleaseTimer === null) {
        petReleaseTimer = window.setTimeout(() => {
          petReleaseTimer = null;
          if (petBusyCount === 0) petWriteWork(null);
        }, PET_RELEASE_DELAY_MS);
      }
    }

    /**
     * 「文字传输」图层：从宠物位置牵一条二次贝塞尔曲线到最新字符，
     * 沿线飞一串该字符的副本，到达时淡出并轻微放大。
     */
    /** 联动线条的实时样式：FlowOverlay 跟随设置写这个对象，绘制时直接读。 */
    const flowStyle = { rainbow: true, hue: 200, width: 6, opacity: 0.85 };

    function createFlowLayer(canvas) {
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      const tokens = [];
      let raf = 0;
      let dpr = 1;
      let stopWatch = null;

      const resize = () => {
        dpr = Math.min(window.devicePixelRatio || 1, 2);
        canvas.width = Math.max(1, Math.floor(window.innerWidth * dpr));
        canvas.height = Math.max(1, Math.floor(window.innerHeight * dpr));
      };
      resize();

      const measure = () => {
        if (stopWatch === null) {
          window.addEventListener('resize', resize);
          stopWatch = () => window.removeEventListener('resize', resize);
        }
      };
      measure();

      const controlPoint = (from, to) => {
        const dx = to.x - from.x;
        const dy = to.y - from.y;
        const distance = Math.hypot(dx, dy) || 1;
        const lift = Math.min(190, distance * 0.42);
        return { x: (from.x + to.x) / 2 - (dy / distance) * lift, y: (from.y + to.y) / 2 + (dx / distance) * lift };
      };

      const pointAt = (from, control, to, t) => {
        const u = 1 - t;
        return {
          x: u * u * from.x + 2 * u * t * control.x + t * t * to.x,
          y: u * u * from.y + 2 * u * t * control.y + t * t * to.y,
        };
      };

      const ease = (value) => (value < 0.5 ? 2 * value * value : 1 - Math.pow(-2 * value + 2, 2) / 2);

      const frame = (now) => {
        raf = 0;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = `600 13px ${MONO}`;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';

        const style = flowStyle;
        const width = Math.min(24, Math.max(0.5, Number(style.width) || 6));
        const alpha = Math.min(1, Math.max(0.25, Number(style.opacity) || 0.85));

        for (let index = tokens.length - 1; index >= 0; index -= 1) {
          const token = tokens[index];
          const elapsed = now - token.start;
          if (elapsed >= token.flight + token.drop) {
            tokens.splice(index, 1);
            continue;
          }
          const dropping = elapsed > token.flight;
          const t = Math.min(1, elapsed / token.flight);
          const eased = ease(t);
          const drop = dropping ? Math.min(1, (elapsed - token.flight) / token.drop) : 0;
          const head = dropping ? token.to : pointAt(token.from, token.control, token.to, eased);
          // 落点阶段线条整条淡出，同时字形从线头垂直落下，像文字从线里掉到输出位置。
          const lineFade = dropping ? Math.max(0, 1 - drop) : 1;

          // 沿曲线铺一条从头到当前字的长线：彩虹模式按位置做色相渐变，并随时间流动。
          const steps = 30;
          const points = [];
          for (let step = 0; step <= steps; step += 1) {
            points.push(pointAt(token.from, token.control, token.to, ((dropping ? 1 : eased) * step) / steps));
          }

          let stroke;
          if (style.rainbow !== false) {
            const gradient = ctx.createLinearGradient(token.from.x, token.from.y, token.to.x, token.to.y);
            const phase = (now / 1000) * 80 + token.hue;
            const stops = 6;
            for (let stop = 0; stop <= stops; stop += 1) {
              gradient.addColorStop(
                stop / stops,
                `hsla(${(phase + stop * 61) % 360}, 100%, ${58 + (stop % 2) * 8}%, ${alpha})`,
              );
            }
            stroke = gradient;
          } else {
            stroke = `hsla(${Number(style.hue) || 0}, 95%, 62%, ${alpha})`;
          }

          const trace = () => {
            ctx.beginPath();
            for (let point = 0; point < points.length; point += 1) {
              if (point === 0) ctx.moveTo(points[point].x, points[point].y);
              else ctx.lineTo(points[point].x, points[point].y);
            }
          };

          // 外发光：加法混合铺一层更宽的同类线，让细线在深色背景上也能看清。
          ctx.save();
          ctx.globalCompositeOperation = 'lighter';
          ctx.globalAlpha = 0.28 * lineFade;
          ctx.lineWidth = width * 2.8;
          ctx.strokeStyle = stroke;
          trace();
          ctx.stroke();
          ctx.restore();

          // 主线。
          ctx.save();
          ctx.globalAlpha = lineFade;
          ctx.lineWidth = width;
          ctx.strokeStyle = stroke;
          trace();
          ctx.stroke();
          ctx.restore();

          if (!dropping) {
            // 头部亮点。
            ctx.beginPath();
            ctx.arc(head.x, head.y, Math.max(1.6, width * 0.72), 0, Math.PI * 2);
            ctx.fillStyle = `hsla(${style.rainbow !== false ? (now / 12 + token.hue) % 360 : Number(style.hue) || 0}, 100%, 72%, ${alpha})`;
            ctx.fill();

            // 尾巴。
            // 个逐渐变小的残影。
            for (let tail = 1; tail <= 3; tail += 1) {
              const back = pointAt(token.from, token.control, token.to, Math.max(0, eased - tail * 0.03));
              ctx.beginPath();
              ctx.arc(back.x, back.y, Math.max(0.8, width * 0.34) - tail * 0.28, 0, Math.PI * 2);
              ctx.fillStyle = `hsla(${token.hue}, 100%, 70%, ${alpha * 0.55})`;
              ctx.fill();
            }
          }

          // 字形：飞行段贴在线头；落点段从线头（上方）垂直落到实际输出位置并淡出。
          let glyphX = head.x;
          let glyphY = head.y;
          let glyphAlpha = 1;
          let glyphScale = 1;
          if (dropping) {
            const fall = drop * drop;
            glyphX = token.to.x;
            glyphY = token.to.y - (1 - fall) * 30;
            glyphAlpha = 1 - Math.max(0, (drop - 0.55) / 0.45);
            glyphScale = 1 - 0.15 * drop;
          } else {
            glyphAlpha = t < 0.1 ? t / 0.1 : 1;
            glyphScale = 1 + Math.sin(eased * Math.PI) * 0.3;
          }
          ctx.save();
          ctx.translate(glyphX, glyphY);
          ctx.scale(glyphScale, glyphScale);
          ctx.globalAlpha = Math.max(0, glyphAlpha);
          ctx.fillStyle = `hsl(${style.rainbow !== false ? token.hue : Number(style.hue) || 0}, 100%, 74%)`;
          ctx.fillText(token.glyph, 0, 0);
          ctx.restore();
        }

        if (tokens.length > 0) raf = window.requestAnimationFrame(frame);
      };

      return {
        emit(from, to, glyph) {
          if (!from || !to) return;
          // 坐标一旦是 NaN，整条线会静默不画（flight 曾被注释吞掉），这里直接拦住。
          if (
            !Number.isFinite(from.x) ||
            !Number.isFinite(from.y) ||
            !Number.isFinite(to.x) ||
            !Number.isFinite(to.y)
          ) {
            return;
          }
          tokens.push({
            from,
            to,
            control: controlPoint(from, to),
            glyph: typeof glyph === 'string' && glyph !== '' ? glyph : '·',
            hue: HUES[Math.floor(Math.random() * HUES.length)],
            start: performance.now(),
            // 飞行 + 落点：落点预判按这两个时长计算提前量。
            flight: FLOW_FLIGHT,
            drop: FLOW_DROP,
          });
          if (tokens.length > 24) tokens.splice(0, tokens.length - 24);
          if (raf === 0) raf = window.requestAnimationFrame(frame);
        },
        clear() {
          if (raf !== 0) window.cancelAnimationFrame(raf);
          raf = 0;
          tokens.length = 0;
          ctx.save();
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.clearRect(0, 0, canvas.width, canvas.height);
          ctx.restore();
        },
        dispose() {
          if (raf !== 0) window.cancelAnimationFrame(raf);
          raf = 0;
          tokens.length = 0;
          if (stopWatch !== null) stopWatch();
          stopWatch = null;
        },
      };
    }

    /**
     * 全屏「文字传输」层：挂到 `shell.overlay` 上，避免被消息容器的裁剪或变换限制。
     * 消息块只往 flowHost.layer 里投递文字包。
     */
    const flowHost = { layer: null };

    /**
     * 对外接口：让第三方强行开/关文字传输线，或把线条起点钉在屏幕坐标上。
     * 通过 `ctx.provide('rainbow-typewriter', api)` 暴露给其它插件；
     * 同一页面上的普通脚本可用 `window.__rainbowTypewriter` 取到同一个对象。
     * 坐标一律是视口 CSS 像素（左上角原点），与 shell.overlay 的画布坐标一致。
     */
    const FLOW_API_NAME = 'rainbow-typewriter';
    const flowControl = { enabled: null, origin: null };
    const flowWatchers = new Set();

    function flowControlSnapshot(extra) {
      const snapshot = {
        enabled: flowControl.enabled,
        origin: flowControl.origin ? { x: flowControl.origin.x, y: flowControl.origin.y } : null,
      };
      if (extra) {
        for (const key of Object.keys(extra)) snapshot[key] = extra[key];
      }
      return snapshot;
    }

    function notifyFlowControl() {
      const snapshot = flowControlSnapshot();
      flowWatchers.forEach((watcher) => {
        try {
          watcher(snapshot);
        } catch (error) {
          petLog('flow watcher error: ' + (error && error.message ? error.message : String(error)));
        }
      });
    }

    function parseFlowPoint(point) {
      if (point === null || point === undefined) return { ok: true, value: null };
      const x = typeof point.x === 'number' ? point.x : Number(point.x);
      const y = typeof point.y === 'number' ? point.y : Number(point.y);
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        return { ok: false, error: 'x and y must be finite numbers' };
      }
      return { ok: true, value: { x, y } };
    }

    const flowApi = {
      version: 1,
      /** 当前强制状态：enabled 为 true/false/null（null = 跟随设置），origin 为固定起点或 null。 */
      state() {
        return flowControlSnapshot();
      },
      /** true 强制开启、false 强制关闭、null 恢复跟随设置里的「与 DSH-PET 联动」。 */
      setEnabled(enabled) {
        flowControl.enabled = enabled === null || enabled === undefined ? null : Boolean(enabled);
        notifyFlowControl();
        return flowControlSnapshot({ ok: true });
      },
      /** 把线条起点固定到屏幕坐标（视口 CSS px）；传 null 恢复从桌宠出发。 */
      setStartPoint(point) {
        const parsed = parseFlowPoint(point);
        if (!parsed.ok) return flowControlSnapshot({ ok: false, error: parsed.error });
        flowControl.origin = parsed.value;
        notifyFlowControl();
        return flowControlSnapshot({ ok: true });
      },
      /** 语义化别名，便于第三方按「线条」命名调用。 */
      setFlowEnabled(enabled) {
        return flowApi.setEnabled(enabled);
      },
      /** 语义化别名：`setFlowStartPoint({ x, y })`。 */
      setFlowStartPoint(point) {
        return flowApi.setStartPoint(point);
      },
      /** 订阅 enabled / origin 变化，返回取消订阅函数。 */
      subscribe(watcher) {
        if (typeof watcher !== 'function') return () => {};
        flowWatchers.add(watcher);
        return () => {
          flowWatchers.delete(watcher);
        };
      },
    };

    /** 色相 → #rrggbb：与线条颜色同步，让调色盘显示当前色相。 */
    function hueToHex(hue) {
      const a = 0.95 * Math.min(0.62, 1 - 0.62);
      const f = (n) => {
        const k = (n + (((hue % 360) + 360) % 360) / 30) % 12;
        const c = 0.62 - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
        return Math.round(255 * c)
          .toString(16)
          .padStart(2, '0');
      };
      return '#' + f(0) + f(8) + f(4);
    }

    /** #rrggbb → 色相（0–360）。取调色盘颜色时换算成色相存进设置。 */
    function hexToHue(hex) {
      const value = String(hex || '');
      if (!/^#[0-9a-f]{6}$/i.test(value)) return null;
      const r = parseInt(value.slice(1, 3), 16) / 255;
      const g = parseInt(value.slice(3, 5), 16) / 255;
      const b = parseInt(value.slice(5, 7), 16) / 255;
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      const delta = max - min;
      if (delta === 0) return 0;
      let raw;
      if (max === r) raw = ((g - b) / delta) % 6;
      else if (max === g) raw = (b - r) / delta + 2;
      else raw = (r - g) / delta + 4;
      return Math.round((((raw * 60) % 360) + 360) % 360);
    }

    /** 线条预览：按当前宽度/透明度/色相（或彩虹）画一段真实曲线，调色时所见即所得。 */
    function FlowPreview({ hue, width, opacity, rainbow, disabled, t }) {
      const canvas = React.useRef(null);
      React.useEffect(() => {
        const element = canvas.current;
        if (!element) return undefined;
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        const boxWidth = element.clientWidth || 260;
        const boxHeight = 48;
        element.width = Math.max(1, Math.round(boxWidth * dpr));
        element.height = Math.max(1, Math.round(boxHeight * dpr));
        const ctx = element.getContext('2d');
        if (!ctx) return undefined;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, boxWidth, boxHeight);
        const from = { x: 14, y: boxHeight - 13 };
        const to = { x: boxWidth - 14, y: 13 };
        const lift = Math.min(30, Math.abs(from.y - to.y) * 0.55 + 24);
        const ctrl = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 - lift };
        const at = (k) => {
          const u = 1 - k;
          return {
            x: u * u * from.x + 2 * u * k * ctrl.x + k * k * to.x,
            y: u * u * from.y + 2 * u * k * ctrl.y + k * k * to.y,
          };
        };
        const path = () => {
          ctx.beginPath();
          ctx.moveTo(from.x, from.y);
          for (let i = 1; i <= 40; i += 1) {
            const point = at(i / 40);
            ctx.lineTo(point.x, point.y);
          }
        };
        const alpha = Math.max(0.35, Math.min(1, opacity));
        const stroke = () => {
          if (rainbow) {
            const gradient = ctx.createLinearGradient(from.x, from.y, to.x, to.y);
            for (let i = 0; i < 7; i += 1) {
              gradient.addColorStop(i / 6, `hsla(${(hue + i * 61) % 360}, 100%, ${58 + (i % 2) * 8}%, ${alpha})`);
            }
            return gradient;
          }
          return `hsla(${hue}, 95%, 62%, ${alpha})`;
        };
        const tone = stroke();
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = 0.3;
        ctx.strokeStyle = tone;
        ctx.lineWidth = width * 2.8;
        path();
        ctx.stroke();
        ctx.globalCompositeOperation = 'source-over';
        ctx.globalAlpha = 1;
        ctx.strokeStyle = tone;
        ctx.lineWidth = width;
        path();
        ctx.stroke();
        const head = to;
        ctx.fillStyle = rainbow ? `hsla(${hue}, 100%, 66%, 0.95)` : `hsla(${hue}, 95%, 70%, 0.95)`;
        ctx.beginPath();
        ctx.arc(head.x, head.y, Math.max(2, width * 0.6), 0, Math.PI * 2);
        ctx.fill();
      }, [hue, width, opacity, rainbow, disabled]);
      return h('canvas', {
        ref: canvas,
        'aria-label': t('flowPreview'),
        role: 'img',
        style: {
          display: 'block',
          width: '100%',
          height: 48,
          marginTop: 8,
          borderRadius: 8,
          background: 'var(--dsw-alias-bg-layer-2)',
          opacity: disabled === true ? 0.45 : 1,
        },
      });
    }

    function FlowOverlay() {
      const canvas = React.useRef(null);
      const settings = useSettings();
      // 设置一变就写进绘制层读取的样式对象，线条立即跟着变。
      flowStyle.rainbow = settings.flowRainbow !== false;
      flowStyle.hue = settings.flowHue;
      flowStyle.width = settings.flowWidth;
      flowStyle.opacity = settings.flowOpacity / 100;
      React.useEffect(() => {
        if (!settings.typewriter && flowHost.layer) flowHost.layer.clear();
      }, [settings.typewriter]);
      React.useEffect(() => {
        const element = canvas.current;
        if (!element) return undefined;
        const instance = createFlowLayer(element);
        flowHost.layer = instance;
        return () => {
          instance.dispose();
          if (flowHost.layer === instance) flowHost.layer = null;
        };
      }, []);
      return h('canvas', {
        ref: canvas,
        className: 'rainbow-typewriter-flow',
        'aria-hidden': true,
        style: {
          position: 'fixed',
          left: 0,
          top: 0,
          width: '100vw',
          height: '100vh',
          pointerEvents: 'none',
          zIndex: 2,
        },
      });
    }

    /* ------------------------------------------------------------------ *
     * Markdown：自带的最小实现（标题 / 段落 / 列表 / 引用 / 围栏代码 / 表格 /
     * 分隔线 / 行内强调与链接），不依赖 Harness 的渲染包。
     * ------------------------------------------------------------------ */

    const FENCE = /^\s*(```+|~~~+)\s*([\w+#.-]*)\s*$/u;
    const HEADING = /^(#{1,6})\s+(.*)$/u;
    const RULE = /^\s*(?:[-*_]\s*){3,}$/u;
    const BULLET = /^(\s*)([-*+])\s+(.*)$/u;
    const ORDERED = /^(\s*)(\d{1,9})[.)]\s+(.*)$/u;
    const TABLE_DIVIDER = /^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)*\|?\s*$/u;
    const QUOTE = /^\s*>\s?(.*)$/u;

    function isBlank(line) {
      return line.trim() === '';
    }

    function splitCells(line) {
      let body = line.trim();
      if (body.startsWith('|')) body = body.slice(1);
      if (body.endsWith('|')) body = body.slice(0, -1);
      return body.split('|').map((cell) => cell.trim());
    }

    /**
     * 把文本切成块，未闭合的结构按普通文本收尾，流式输出时也不会报错。
     * @param source - Markdown 源文本。
     * @returns 块数组。
     */
    function parseBlocks(source) {
      const lines = String(source == null ? '' : source).replace(/\r\n?/gu, '\n').split('\n');
      const blocks = [];
      let index = 0;

      while (index < lines.length) {
        const line = lines[index];
        if (isBlank(line)) {
          index += 1;
          continue;
        }

        const fence = FENCE.exec(line);
        if (fence) {
          const marker = fence[1];
          const lang = fence[2] || '';
          index += 1;
          const body = [];
          while (index < lines.length && !FENCE.test(lines[index])) {
            body.push(lines[index]);
            index += 1;
          }
          if (index < lines.length) index += 1;
          blocks.push({ type: 'code', lang, code: body.join('\n') });
          continue;
        }

        const heading = HEADING.exec(line);
        if (heading) {
          blocks.push({
            type: 'heading',
            level: heading[1].length,
            text: heading[2].trim(),
          });
          index += 1;
          continue;
        }

        if (RULE.test(line)) {
          blocks.push({ type: 'rule' });
          index += 1;
          continue;
        }

        if (QUOTE.test(line)) {
          const body = [];
          while (index < lines.length && QUOTE.test(lines[index])) {
            body.push(QUOTE.exec(lines[index])[1]);
            index += 1;
          }
          blocks.push({ type: 'quote', blocks: parseBlocks(body.join('\n')) });
          continue;
        }

        if (
          line.includes('|') &&
          index + 1 < lines.length &&
          TABLE_DIVIDER.test(lines[index + 1]) &&
          lines[index + 1].includes('-')
        ) {
          const head = splitCells(line);
          index += 2;
          const rows = [];
          while (index < lines.length && lines[index].includes('|') && !isBlank(lines[index])) {
            rows.push(splitCells(lines[index]));
            index += 1;
          }
          blocks.push({ type: 'table', head, rows });
          continue;
        }

        if (BULLET.test(line) || ORDERED.test(line)) {
          const bullet = BULLET.test(line);
          const pattern = bullet ? BULLET : ORDERED;
          const items = [];
          while (index < lines.length && pattern.test(lines[index])) {
            const match = pattern.exec(lines[index]);
            items.push(bullet ? match[3] : `${match[2]}. ${match[3]}`);
            index += 1;
            // 缩进的续行并入上一条。
            while (
              index < lines.length &&
              !isBlank(lines[index]) &&
              /^\s{2,}/u.test(lines[index]) &&
              !pattern.test(lines[index])
            ) {
              items[items.length - 1] += '\n' + lines[index].trim();
              index += 1;
            }
          }
          blocks.push({ type: 'list', ordered: !bullet, items });
          continue;
        }

        const paragraph = [];
        while (index < lines.length && !isBlank(lines[index])) {
          const current = lines[index];
          if (
            paragraph.length > 0 &&
            (FENCE.test(current) ||
              HEADING.test(current) ||
              RULE.test(current) ||
              QUOTE.test(current) ||
              BULLET.test(current) ||
              ORDERED.test(current))
          ) {
            break;
          }
          paragraph.push(current);
          index += 1;
        }
        blocks.push({ type: 'paragraph', text: paragraph.join('\n') });
      }

      return blocks;
    }

    /** 行内强调、代码、链接；解析失败的片段按纯文本渲染。 */
    function isWordChar(value) {
      return value !== '' && /[\p{L}\p{N}]/u.test(value);
    }

    function renderInline(text, keyBase) {
      const nodes = [];
      const source = String(text == null ? '' : text);
      const pattern =
        /(`+)([\s\S]*?)\1|(\*\*|__)([\s\S]+?)\3|(\*|_)(?!\s)([\s\S]+?)\5|~~([\s\S]+?)~~|\[([^\]]*)\]\(\s*([^)\s]+?)(?:\s+"[^"]*")?\s*\)|(https?:\/\/[^\s<>()]+)/gu;
      let last = 0;
      let match = pattern.exec(source);
      let key = 0;

      const pushText = (value) => {
        if (value === '') return;
        value.split('\n').forEach((part, lineIndex) => {
          if (lineIndex > 0) nodes.push(h('br', { key: `${keyBase}-br-${key++}` }));
          if (part !== '') nodes.push(part);
        });
      };

      while (match) {
        if (match.index > last) pushText(source.slice(last, match.index));
        const token = match[0];
        // 下划线强调不跨越单词：snake_case_name 必须原样保留（CommonMark 同规则）
        const underscore =
          (match[5] === '_' && match[6] !== undefined) || (match[3] === '__' && match[4] !== undefined);
        if (underscore) {
          const before = match.index > 0 ? source[match.index - 1] : '';
          const after = source[match.index + token.length] || '';
          if (isWordChar(before) || isWordChar(after)) {
            pushText(token);
            last = match.index + token.length;
            match = pattern.exec(source);
            continue;
          }
        }
        if (match[2] !== undefined) {
          nodes.push(
            h(
              'code',
              {
                key: `${keyBase}-c-${key++}`,
                style: {
                  fontFamily: MONO,
                  fontSize: '0.88em',
                  padding: '1px 5px',
                  borderRadius: 4,
                  color: 'var(--dsw-alias-label-primary)',
                  WebkitTextFillColor: 'var(--dsw-alias-label-primary)',
                  background: 'var(--dsw-alias-bg-layer-2)',
                  border: '1px solid var(--dsw-alias-border-l2)',
                },
              },
              match[2],
            ),
          );
        } else if (match[4] !== undefined) {
          nodes.push(h('strong', { key: `${keyBase}-b-${key++}` }, renderInline(match[4], `${keyBase}-b${key++}`)));
        } else if (match[6] !== undefined) {
          nodes.push(h('em', { key: `${keyBase}-i-${key++}` }, renderInline(match[6], `${keyBase}-i${key++}`)));
        } else if (match[7] !== undefined) {
          nodes.push(h('del', { key: `${keyBase}-s-${key++}` }, renderInline(match[7], `${keyBase}-s${key++}`)));
        } else if (match[8] !== undefined) {
          const href = match[9];
          const safe = /^(?:https?:|mailto:|#|\/)/u.test(href) ? href : undefined;
          const label = match[8] || href;
          nodes.push(
            safe
              ? h(
                  'a',
                  {
                    key: `${keyBase}-a-${key++}`,
                    href: safe,
                    target: '_blank',
                    rel: 'noreferrer noopener',
                    style: { color: 'var(--dsw-alias-brand-primary)', textDecoration: 'underline' },
                  },
                  label,
                )
              : label,
          );
        } else {
          nodes.push(
            h(
              'a',
              {
                key: `${keyBase}-u-${key++}`,
                href: token,
                target: '_blank',
                rel: 'noreferrer noopener',
                style: { color: 'var(--dsw-alias-brand-primary)', textDecoration: 'underline' },
              },
              token,
            ),
          );
        }
        last = match.index + token.length;
        match = pattern.exec(source);
      }
      if (last < source.length) pushText(source.slice(last));
      return nodes;
    }

    function CopyableCode({ lang, code, labels }) {
      const [done, setDone] = React.useState(false);
      const timer = React.useRef(0);
      React.useEffect(() => () => window.clearTimeout(timer.current), []);
      const copy = () => {
        try {
          if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            navigator.clipboard.writeText(code).then(
              () => {
                setDone(true);
                timer.current = window.setTimeout(() => setDone(false), 1200);
              },
              () => {},
            );
          }
        } catch {
          /* 剪贴板不可用时静默忽略 */
        }
      };
      return h(
        'div',
        {
          style: {
            margin: '8px 0',
            borderRadius: 8,
            border: '1px solid var(--dsw-alias-border-l2)',
            background: 'var(--dsw-alias-bg-layer-1)',
            overflow: 'hidden',
          },
        },
        h(
          'div',
          {
            style: {
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              padding: '4px 10px',
              borderBottom: '1px solid var(--dsw-alias-border-l2)',
              color: 'var(--dsw-alias-label-secondary)',
              fontSize: 12,
            },
          },
          h('span', null, lang || labels.code),
          h(
            'button',
            {
              type: 'button',
              onClick: copy,
              style: {
                border: '1px solid var(--dsw-alias-border-l2)',
                background: 'transparent',
                color: 'var(--dsw-alias-label-secondary)',
                borderRadius: 6,
                padding: '1px 8px',
                fontSize: 12,
                cursor: 'pointer',
              },
            },
            done ? labels.copied : labels.copy,
          ),
        ),
        h(
          'pre',
          {
            style: {
              margin: 0,
              padding: '10px 12px',
              overflowX: 'auto',
              fontFamily: MONO,
              fontSize: 12.5,
              lineHeight: 1.55,
              color: 'var(--dsw-alias-label-primary)',
            },
          },
          h('code', null, code),
        ),
      );
    }

    function renderBlocks(blocks, options) {
      const { labels, keyPrefix } = options;
      return blocks.map((block, index) => {
        const key = `${keyPrefix}-${block.type}-${index}`;
        switch (block.type) {
          case 'paragraph':
            return h(
              'p',
              { key, style: { margin: '0 0 8px', whiteSpace: 'normal' } },
              renderInline(block.text, key),
            );
          case 'heading': {
            const size = [0, 20, 18, 16, 15, 14, 14][block.level] || 14;
            return h(
              'div',
              {
                key,
                role: 'heading',
                'aria-level': block.level,
                style: {
                  fontSize: size,
                  fontWeight: 600,
                  lineHeight: 1.4,
                  margin: '10px 0 6px',
                },
              },
              renderInline(block.text, key),
            );
          }
          case 'code':
            return h(CopyableCode, { key, lang: block.lang, code: block.code, labels });
          case 'quote':
            return h(
              'blockquote',
              {
                key,
                style: {
                  margin: '8px 0',
                  padding: '2px 0 2px 12px',
                  borderLeft: '3px solid var(--dsw-alias-border-l2)',
                },
              },
              renderBlocks(block.blocks, { labels, keyPrefix: key }),
            );
          case 'list': {
            const listStyle = {
              margin: '6px 0',
              paddingLeft: 22,
              display: 'flex',
              flexDirection: 'column',
              gap: 3,
            };
            const items = block.items.map((item, itemIndex) =>
              h('li', { key: `${key}-li-${itemIndex}` }, renderInline(item, `${key}-li-${itemIndex}`)),
            );
            return block.ordered
              ? h('ol', { key, style: listStyle }, items)
              : h('ul', { key, style: listStyle }, items);
          }
          case 'table': {
            const cell = (value, cellKey, header) =>
              h(
                header ? 'th' : 'td',
                {
                  key: cellKey,
                  style: {
                    border: '1px solid var(--dsw-alias-border-l2)',
                    padding: '4px 8px',
                    textAlign: 'left',
                    fontWeight: header ? 600 : 400,
                    background: header ? 'var(--dsw-alias-bg-layer-1)' : 'transparent',
                  },
                },
                renderInline(value, cellKey),
              );
            return h(
              'div',
              { key, style: { margin: '8px 0', overflowX: 'auto' } },
              h(
                'table',
                { style: { borderCollapse: 'collapse', fontSize: 13 } },
                h(
                  'thead',
                  null,
                  h(
                    'tr',
                    null,
                    block.head.map((value, cellIndex) =>
                      cell(value, `${key}-h-${cellIndex}`, true),
                    ),
                  ),
                ),
                h(
                  'tbody',
                  null,
                  block.rows.map((row, rowIndex) =>
                    h(
                      'tr',
                      { key: `${key}-r-${rowIndex}` },
                      block.head.map((_, cellIndex) =>
                        cell(row[cellIndex] || '', `${key}-r-${rowIndex}-c-${cellIndex}`, false),
                      ),
                    ),
                  ),
                ),
              ),
            );
          }
          case 'rule':
            return h('hr', {
              key,
              style: {
                border: 0,
                borderTop: '1px solid var(--dsw-alias-border-l2)',
                margin: '12px 0',
              },
            });
          default:
            return null;
        }
      });
    }

    /* ------------------------------------------------------------------ *
     * 粒子：每个文本块一个覆盖画布，rAF 只在有存活粒子时运行。
     * ------------------------------------------------------------------ */

    /** 最后一段可见文字的屏幕矩形（打字机光标与粒子发射点）。 */
    function lastGlyphRect(holder) {
      if (typeof document === 'undefined' || !holder) return null;
      const walker = document.createTreeWalker(holder, NodeFilter.SHOW_TEXT, null);
      let lastNode = null;
      while (walker.nextNode()) {
        const node = walker.currentNode;
        if (node && node.data && node.data.trim() !== '') lastNode = node;
      }
      if (!lastNode) return null;
      try {
        const range = document.createRange();
        const end = lastNode.data.length;
        range.setStart(lastNode, Math.max(0, end - 1));
        range.setEnd(lastNode, end);
        const rect = range.getClientRects()[0] || range.getBoundingClientRect();
        return rect && rect.width + rect.height > 0 ? rect : null;
      } catch {
        return null;
      }
    }

    function prefersDarkScheme() {
      try {
        return window.matchMedia('(prefers-color-scheme: dark)').matches;
      } catch (error) {
        return true;
      }
    }

    function createSparkLayer(canvas) {
      const painter = canvas.getContext('2d');
      const items = [];
      let frame = 0;
      let last = 0;
      let dpr = 1;
      // 深色主题用叠加（lighter）会有霓虹光晕；浅色主题下叠加会把颜色加到近似白色，
      // 粒子几乎看不见，所以浅色改用正常混合。
      let blend = prefersDarkScheme();

      function resize() {
        const width = canvas.clientWidth || 0;
        const height = canvas.clientHeight || 0;
        const ratio = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
        blend = prefersDarkScheme();
        if (width === 0 || height === 0) return;
        // 长回复会让画布跟着正文一起变高；超过单边上限后浏览器会直接丢弃这张画布，
        // 粒子就整体消失。这里按上限回退像素比，宁可略糊也保证画得出来。
        const fit = Math.min(1, CANVAS_MAX_SIDE / Math.max(1, width * ratio), CANVAS_MAX_SIDE / Math.max(1, height * ratio));
        const useRatio = Math.max(0.05, ratio * fit);
        const nextW = Math.min(CANVAS_MAX_SIDE, Math.max(1, Math.round(width * useRatio)));
        const nextH = Math.min(CANVAS_MAX_SIDE, Math.max(1, Math.round(height * useRatio)));
        if (canvas.width === nextW && canvas.height === nextH && dpr === useRatio) return;
        dpr = useRatio;
        canvas.width = nextW;
        canvas.height = nextH;
        painter.setTransform(dpr, 0, 0, dpr, 0, 0);
      }

      function step(now) {
        frame = 0;
        const dt = last === 0 ? 0.016 : Math.min(0.05, (now - last) / 1000);
        last = now;
        try {
          painter.clearRect(0, 0, canvas.width, canvas.height);
          painter.globalCompositeOperation = blend ? 'lighter' : 'source-over';
          for (let i = items.length - 1; i >= 0; i -= 1) {
            const particle = items[i];
            particle.life -= dt;
            if (particle.life <= 0) {
              items.splice(i, 1);
              continue;
            }
            const k = particle.life / particle.maxLife;
            if (particle.ring) {
              const radius = Math.max(0.2, particle.size * (0.35 + (1 - k) * 2.2));
              painter.strokeStyle = `hsla(${particle.hue}, 96%, 68%, ${k * 0.55})`;
              painter.lineWidth = 1.4;
              painter.beginPath();
              painter.arc(particle.x, particle.y, radius, 0, Math.PI * 2);
              painter.stroke();
              continue;
            }
            particle.vy += 220 * dt;
            particle.vx *= 0.965;
            particle.vy *= 0.985;
            particle.x += particle.vx * dt;
            particle.y += particle.vy * dt;
            const fade = Math.min(1, k) * particle.alpha;
            // 外层光晕 + 内层高光，比单层圆点更“星火”。
            painter.fillStyle = `hsla(${particle.hue}, 100%, 72%, ${fade * 0.35})`;
            painter.beginPath();
            painter.arc(particle.x, particle.y, Math.max(0.2, particle.size * (0.9 + 0.9 * k)), 0, Math.PI * 2);
            painter.fill();
            painter.fillStyle = `hsla(${particle.hue}, 95%, ${particle.light}%, ${fade})`;
            painter.beginPath();
            painter.arc(particle.x, particle.y, Math.max(0.2, particle.size * (0.35 + 0.5 * k)), 0, Math.PI * 2);
            painter.fill();
          }
          painter.globalCompositeOperation = 'source-over';
        } catch (error) {
          // 单帧异常不能让整条动画链断掉：清空并允许下一次 emit 重新起帧。
          frame = 0;
          last = 0;
          items.length = 0;
          petLog('spark frame error: ' + String((error && error.message) || error));
          return;
        }
        if (frame === 0 && items.length > 0) {
          frame = window.requestAnimationFrame(step);
        } else if (items.length === 0) {
          frame = 0;
          last = 0;
        }
      }

      function emit(x, y, count, ring) {
        if (!painter || !Number.isFinite(x) || !Number.isFinite(y)) return;
        resize();
        if (canvas.width <= 1 || canvas.height <= 1) return;
        for (let i = 0; i < count; i += 1) {
          const angle = -Math.PI / 2 + (Math.random() - 0.5) * 2.4;
          const speed = 40 + Math.random() * 150;
          const life = 0.45 + Math.random() * 0.6;
          items.push({
            x,
            y,
            vx: Math.cos(angle) * speed,
            vy: Math.sin(angle) * speed - 30,
            life,
            maxLife: life,
            size: 1.1 + Math.random() * 1.9,
            hue: HUES[(Math.random() * HUES.length) | 0],
            light: 62 + Math.random() * 24,
            alpha: 0.55 + Math.random() * 0.45,
          });
        }
        if (ring) {
          items.push({
            ring: true,
            x,
            y,
            size: 5 + Math.random() * 4,
            life: 0.42,
            maxLife: 0.42,
            hue: HUES[(Math.random() * HUES.length) | 0],
          });
        }
        while (items.length > sparkCap) items.shift();
        if (frame === 0) {
          last = 0;
          frame = window.requestAnimationFrame(step);
        }
      }

      function destroy() {
        if (frame !== 0) window.cancelAnimationFrame(frame);
        frame = 0;
        items.length = 0;
      }

      return {
        emit,
        resize,
        destroy,
        count: () => items.length,
        canvas,
      };
    }

    /* ------------------------------------------------------------------ *
     * 打字机正文：逐字显现 + 光标，粒子由覆盖画布叠在上面。
     * ------------------------------------------------------------------ */

    /**
     * 彩虹正文：用 background-clip:text 把「静态」彩虹渐变裁进字形。
     * 渐变按固定长度平铺，长段落每 420px 就循环一遍色相，短句也不会只剩一两种颜色。
     * 不做动画（不随时间变色）。
     * 必须写成行内样式：根节点的行内 `color` 优先级高，class 规则会被覆盖，
     * 之前用 class 的方案文字仍是白色。
     */
    const RAINBOW_STYLE = {
      color: 'transparent',
      backgroundImage: 'linear-gradient(90deg,#ff4d6d,#ffb703,#5ee38a,#4dc9ff,#9d6bff,#ff4d6d)',
      backgroundRepeat: 'repeat',
      backgroundSize: '420px 100%',
      WebkitBackgroundClip: 'text',
      backgroundClip: 'text',
    };

    /**
     * 粒子数量超过基准值后，飞溅半径变大；画布比正文容器外扩一圈，避免粒子在边缘被裁掉。
     * 基准是 3（不是当前默认值 10）：默认密度也要留出外扩空间。
     * @param count - 每字粒子数。
     * @returns 外扩像素。
     */
    function particlePad(count) {
      const value = Number.isFinite(count)
        ? Math.min(PARTICLE_MAX, Math.max(PARTICLE_MIN, Math.round(count)))
        : PARTICLE_DEFAULT;
      return Math.min(140, Math.max(0, (value - PARTICLE_PAD_BASE) * 10));
    }

    function TypewriterMarkdown({ text, streaming, interrupted, labels, animate, particles, particleCount, link, speedOn, cps, rainbow, fromStart, forceMotion }) {
      // fromStart：设置页预览用。聊天里挂载时文本已经完整，直接给全文；
      // 预览要的是「从头播一遍」，所以从 0 开始。
      // 例外：回复还在流式生成时新出现的文本块（例如工具调用之后另起的段落），
      // 它挂载时已带着一段前缀文字，若直接给全文，前缀会「瞬间出现、没有粒子」，
      // 看起来就像效果从中间断掉了。这类块也从 0 开始补播。
      const [shown, setShown] = React.useState(
        fromStart === true || streaming === true ? 0 : text.length,
      );
      const mountedLog = React.useRef(false);
      const tailLog = React.useRef(false);
      const skippedLog = React.useRef(false);
      const caretEl = React.useRef(null);
      const holder = React.useRef(null);
      const canvas = React.useRef(null);
      const lastFlow = React.useRef(0);
      const layer = React.useRef(null);
      const burst = React.useRef(0);
      const glyphPoint = React.useRef(null);
      const reduced = React.useRef(prefersReducedMotion());
      const particlesRef = React.useRef(particles);
      particlesRef.current = particles;
      const countValue =
        typeof particleCount === 'number' && Number.isFinite(particleCount)
          ? Math.min(PARTICLE_MAX, Math.max(PARTICLE_MIN, Math.round(particleCount)))
          : PARTICLE_DEFAULT;
      const pad = particlePad(countValue);
      sparkCap = Math.max(MAX_PARTICLES, countValue * 60);
      const body = typeof text === 'string' ? text : '';
      const motion = animate !== false && (forceMotion === true || !reduced.current);
      // 超长保护只在「挂载时就已经很长」的情况下生效：流式过程中越过上限，不能中途
      // 把动画掐掉（表现为打着打着粒子突然消失、全文瞬现），已经开始的动画要跑完。
      const started = React.useRef(fromStart === true);
      const animateable = motion && (body.length <= MAX_ANIMATED_CHARS || started.current);
      const cpsValue =
        typeof cps === 'number' && Number.isFinite(cps) && cps > 0
          ? Math.min(SPEED_MAX, Math.max(SPEED_MIN, cps))
          : SETTINGS_DEFAULTS.speedCps;
      // 「限速」优先：开启后不管模型吐字多快，都按设定速度逐字显现，方便观察动画。
      const slow = animateable && speedOn === true;

      React.useEffect(() => {
        if (body.length < shown) {
          setShown(body.length);
          return undefined;
        }
        if (!animateable) {
          if (shown !== body.length) setShown(body.length);
          return undefined;
        }
        // 用户点了暂停：立刻给终稿，正在走的重放和限速节奏都必须停住。
        if (interrupted) {
          if (shown !== body.length) setShown(body.length);
          return undefined;
        }
        if (shown >= body.length) return undefined;
        const backlog = body.length - shown;
        let delay = TICK_MS;
        // 长文本每拍都要重排整段 Markdown，节奏放慢一点，别把主线程压到掉帧。
        if (body.length > 3000) delay = Math.max(delay, 32);
        let step = backlog > 400 ? Math.ceil(backlog / 8) : backlog > 120 ? 4 : backlog > 40 ? 2 : 1;
        if (slow) {
          delay = Math.max(TICK_MS, Math.round(1000 / cpsValue));
          step = Math.max(1, Math.round((cpsValue * delay) / 1000));
        } else if (!streaming) {
          // 流已经结束但还有尾巴没显完：继续逐字补完（不整段瞬显），
          // 这样整条回复都有打字与粒子，而不是后半段突然出现。
          if (!tailLog.current) {
            tailLog.current = true;
            petLog('tail replay backlog=' + String(backlog) + ' len=' + String(body.length));
          }
          step = backlog > 240 ? Math.ceil(backlog / 6) : 3;
        }
        const timer = window.setTimeout(() => {
          setShown((value) => Math.min(value + step, body.length));
        }, delay);
        return () => window.clearTimeout(timer);
      }, [body, streaming, interrupted, shown, animateable, slow, cpsValue]);
      React.useEffect(() => {
        const element = canvas.current;
        if (!element) return undefined;
        const instance = createSparkLayer(element);
        layer.current = instance;
        instance.resize();
        const observer =
          typeof ResizeObserver === 'function' ? new ResizeObserver(() => instance.resize()) : null;
        if (observer) observer.observe(element);
        return () => {
          if (observer) observer.disconnect();
          instance.destroy();
          if (layer.current === instance) layer.current = null;
        };
      }, []);

      // 只要还有没显完的字就算「打字中」：流式、限速重放、以及流结束后的补播都算，
      // 否则补播阶段会没有粒子与传输线条。
      const typing = !interrupted && animateable && shown < body.length;
      React.useEffect(() => {
        if (typing) started.current = true;
      }, [typing]);
      // 传输线开关分三层优先级：第三方强制（flowControl.enabled）> 固定起点 > 设置里的联动开关。
      // 固定起点时即使没装桌宠也能画线；从宠物出发才需要桌宠可用。
      const flowFixed = flowControl.origin !== null;
      const flowGate =
        flowControl.enabled === null ? flowFixed || link === true : flowControl.enabled !== false;
      const petOn = typing && flowGate && (flowFixed || petAvailable());
      const loggedRef = React.useRef(false);

      React.useEffect(() => {
        if (mountedLog.current) return;
        mountedLog.current = true;
        // 每个文本块挂载时记一次：能区分「整个块没动画」和「动画中途停住」。
        petLog(
          'block mount len=' +
            String(text.length) +
            ' streaming=' +
            String(streaming) +
            ' animate=' +
            String(animate) +
            ' motion=' +
            String(motion) +
            ' particles=' +
            String(particles) +
            ' speed=' +
            String(speedOn),
        );
      }, []);

      React.useEffect(() => {
        if (animateable || skippedLog.current) return;
        skippedLog.current = true;
        petLog(
          'animate skipped len=' + String(body.length) + ' motion=' + String(motion) + ' max=' + String(MAX_ANIMATED_CHARS),
        );
      }, [animateable, body.length, motion]);

      React.useEffect(() => {
        if (!typing || loggedRef.current) return;
        loggedRef.current = true;
        petLog(
          'typing: link=' +
            String(link) +
            ' pets=' +
            String(petPoints().length) +
            ' layer=' +
            String(!!flowHost.layer),
        );
      }, [typing, link]);

      React.useEffect(() => {
        // 起点固定在坐标上时不该把桌宠切进忙碌态，只在实际从宠物出发时联动。
        if (!petOn || flowFixed) return undefined;
        acquirePetBusy();
        return () => releasePetBusy();
      }, [petOn, flowFixed]);

      // 实测吐出速度（字/秒），用来把线条落点提前到「token 抵达时文字会到的地方」。
      const rateRef = React.useRef({ at: 0, shown: 0, cps: 24 });
      React.useEffect(() => {
        const now = performance.now();
        const prev = rateRef.current;
        if (prev.at === 0) {
          rateRef.current = { at: now, shown, cps: 24 };
          return;
        }
        const dt = now - prev.at;
        if (dt < 120) return;
        const cps = ((shown - prev.shown) * 1000) / dt;
        const clamped = Math.max(6, Math.min(600, cps));
        rateRef.current = { at: now, shown, cps: prev.cps * 0.45 + clamped * 0.55 };
      }, [shown]);

      // 每帧最多发一个「文字包」，沿贝塞尔曲线从宠物飞到最新字形。
      React.useEffect(() => {
        if (!petOn) return undefined;
        const now = performance.now();
        if (now - lastFlow.current < 40) return undefined;
        lastFlow.current = now;
        const raf = window.requestAnimationFrame(() => {
          const instance = flowHost.layer;
          if (!instance) return;
          const to = lastGlyphRect(holder.current);
          // 起点：第三方固定了屏幕坐标就用它，否则在多只宠物间轮转。
          const from = flowControl.origin
            ? { x: flowControl.origin.x, y: flowControl.origin.y }
            : nextPetPoint();
          if (!to || !from) return;
          // 落点 = 当前字右缘 + 半个字宽，再按提前字数向前预判。
          // 用户要求：同一时刻最多只有最新一根线条领先当前输出 1–3 个字位，
          // 更早发出的线条都落在已输出文字之内，不允许比最右边那根还靠右。
          const advance = to.width > 0 ? to.width : 8;
          const rate = rateRef.current.cps;
          const ahead = Math.max(1, Math.min(3, Math.round((rate * FLOW_LEAD_MS) / 1000)));
          const total = 0.55 + ahead;
          let tx = to.right + advance * total;
          let ty = to.top + to.height / 2;
          const holderEl = holder.current;
          if (holderEl) {
            const style = window.getComputedStyle(holderEl);
            const box = holderEl.getBoundingClientRect();
            const padLeft = parseFloat(style.paddingLeft) || 0;
            const padRight = parseFloat(style.paddingRight) || 0;
            // 行内可用区间：去掉左右内边距，再各留半个字宽，避免压到边框上。
            const leftLimit = box.left + padLeft + advance * 0.5;
            const rightLimit = box.right - padRight - advance * 0.5;
            const span = rightLimit - leftLimit;
            let lineH = parseFloat(style.lineHeight);
            if (!Number.isFinite(lineH) || lineH <= 0) lineH = Math.max(to.height * 1.5, 16);
            const perLine = Math.max(1, Math.floor(span / advance));
            const room = Math.max(0, Math.floor((rightLimit - to.right) / advance));
            if (total > room) {
              // 本行剩余空间不够：先折行，再按整行字数换算，最后落到目标行。
              const rest = total - room;
              const lines = Math.ceil(rest / perLine);
              const offset = rest - (lines - 1) * perLine;
              tx = leftLimit + offset * advance;
              ty += lineH * lines;
              const limitY = box.bottom - lineH * 0.5;
              if (ty > limitY) ty = limitY;
            }
          }
          instance.emit(from, { x: tx, y: ty }, body.charAt(shown - 1));
        });
        return () => window.cancelAnimationFrame(raf);
      }, [shown, petOn, body]);

      React.useEffect(() => {
        if (!typing || reduced.current || particlesRef.current === false) return;
        const element = holder.current;
        if (!element) return;
        let instance = layer.current;
        if (!instance || instance.canvas !== canvas.current) {
          // 画布被 React 重建过（例如整条消息重挂载）：旧实例的 rAF 与粒子作废，重新挂一层。
          if (instance) instance.destroy();
          instance = canvas.current ? createSparkLayer(canvas.current) : null;
          layer.current = instance;
        }
        if (!instance) return;
        instance.resize();
        const rect = lastGlyphRect(element);
        const base = element.getBoundingClientRect();
        let pointX;
        let pointY;
        if (rect) {
          pointX = rect.left - base.left + pad + rect.width / 2;
          pointY = rect.top - base.top + pad + rect.height / 2;
          glyphPoint.current = { x: pointX, y: pointY };
        } else if (glyphPoint.current) {
          // 切到空白/块边界时取不到字形矩形：从上一个落点附近继续冒，别让粒子断档。
          pointX = glyphPoint.current.x + 6;
          pointY = glyphPoint.current.y;
        } else {
          pointX = pad + base.width * 0.5;
          pointY = pad + base.height * 0.85;
        }
        burst.current += 1;
        instance.emit(pointX, pointY, countValue, burst.current % 6 === 0);
        if (burst.current % 40 === 0) {
          petLog(
            'spark burst=' +
              String(burst.current) +
              ' alive=' +
              String(instance.count()) +
              ' shown=' +
              String(shown) +
              '/' +
              String(body.length) +
              ' css=' +
              String(canvas.current ? canvas.current.clientWidth : -1) +
              'x' +
              String(canvas.current ? canvas.current.clientHeight : -1) +
              ' back=' +
              String(canvas.current ? canvas.current.width : -1) +
              'x' +
              String(canvas.current ? canvas.current.height : -1) +
              ' pt=' +
              String(Math.round(pointX)) +
              ',' +
              String(Math.round(pointY)) +
              ' lay=' +
              String(instance.canvas ? instance.canvas.width : -1) +
              'x' +
              String(instance.canvas ? instance.canvas.height : -1),
          );
        }
        if (rect) {
          // 光标用直写样式，不放进 state：每次 setState 会让整段 Markdown 再解析一遍，
          // 长文本时足以把主线程拖到掉帧。样式全部直写，React 不再托管这个 span。
          const caret = caretEl.current;
          if (caret) {
            Object.assign(caret.style, {
              position: 'absolute',
              width: '2px',
              borderRadius: '1px',
              background: 'var(--dsw-alias-brand-primary)',
              boxShadow: '0 0 6px var(--dsw-alias-brand-primary)',
              pointerEvents: 'none',
              zIndex: '2',
              left: Math.round(rect.right - base.left + 1) + 'px',
              top: Math.round(rect.top - base.top) + 'px',
              height: Math.max(12, Math.round(rect.height)) + 'px',
            });
          }
        }
      }, [shown, typing, countValue, pad]);

      if (!typing) {
        // 已结束的消息不做动画，直接给最终排版。
        return h(
          'div',
          {
            ref: holder,
            className: 'rainbow-typewriter-root',
            style: rainbow ? { ...STYLE_ROOT, ...RAINBOW_STYLE, position: 'relative' } : { ...STYLE_ROOT, position: 'relative' },
          },
          renderBlocks(parseBlocks(body), { labels, keyPrefix: 'md' }),
          h('canvas', {
            ref: canvas,
            'aria-hidden': true,
            style: {
              position: 'absolute',
              // 必须显式给 CSS 尺寸：canvas 是替换元素，只写 `inset` 时布局尺寸会退回
              // 固有尺寸 300×150，粒子只能画在正文左上角那一小块，正文一长就「看不见」了。
              left: -pad,
              top: -pad,
              width: `calc(100% + ${pad * 2}px)`,
              height: `calc(100% + ${pad * 2}px)`,
              pointerEvents: 'none',
              zIndex: 1,
            },
          }),
        );
      }

      const visible = body.slice(0, shown);
      return h(
        'div',
        {
          ref: holder,
          className: 'rainbow-typewriter-root',
          style: rainbow ? { ...STYLE_ROOT, ...RAINBOW_STYLE, position: 'relative' } : { ...STYLE_ROOT, position: 'relative' },
        },
        renderBlocks(parseBlocks(visible), { labels, keyPrefix: 'md' }),
        h('canvas', {
          ref: canvas,
          'aria-hidden': true,
          style: {
            position: 'absolute',
            left: -pad,
            top: -pad,
            width: `calc(100% + ${pad * 2}px)`,
            height: `calc(100% + ${pad * 2}px)`,
            pointerEvents: 'none',
            zIndex: 1,
          },
        }),
        h('span', { 'aria-hidden': true, ref: caretEl }),
      );
    }

    const STYLE_ROOT = {
      fontSize: 14,
      lineHeight: 1.65,
      color: 'var(--dsw-alias-label-primary)',
      wordBreak: 'break-word',
    };

    /** 思考过程：折叠展示，不走打字机。 */
    function ReasoningBlock({ text, labels, t }) {
      const blocks = React.useMemo(() => parseBlocks(text), [text]);
      return h(
        'details',
        {
          style: {
            margin: '6px 0',
            borderRadius: 8,
            border: '1px solid var(--dsw-alias-border-l2)',
            background: 'var(--dsw-alias-bg-layer-1)',
            padding: '4px 10px',
            color: 'var(--dsw-alias-label-secondary)',
            fontSize: 13,
          },
        },
        h(
          'summary',
          { style: { cursor: 'pointer', userSelect: 'none', padding: '4px 0' } },
          t('reasoning'),
        ),
        h('div', { style: { ...STYLE_ROOT, fontSize: 13 } }, renderBlocks(blocks, { labels, keyPrefix: 'rs' })),
      );
    }

    /* ------------------------------------------------------------------ *
     * 图片块：由本渲染器自己画出缩略图（官方图库属于另一个 bundle 的子插槽，
     * 替换 assistant-step 后不再可用），只依赖 owner 传来的 `loadImage`。
     * ------------------------------------------------------------------ */

    function MessageThumb({ attachment, loadImage, label }) {
      const peeked = React.useMemo(() => {
        try {
          return loadImage && typeof loadImage.peek === 'function'
            ? loadImage.peek(attachment)
            : undefined;
        } catch {
          return undefined;
        }
      }, [attachment, loadImage]);
      const [src, setSrc] = React.useState(typeof peeked === 'string' ? peeked : '');
      const [failed, setFailed] = React.useState(false);

      React.useEffect(() => {
        let cancelled = false;
        if (src || !attachment) return () => {};
        if (typeof loadImage !== 'function') {
          setFailed(true);
          return () => {};
        }
        Promise.resolve()
          .then(() => loadImage(attachment))
          .then(
            (url) => {
              if (!cancelled && typeof url === 'string' && url !== '') setSrc(url);
            },
            () => {
              if (!cancelled) setFailed(true);
            },
          );
        return () => {
          cancelled = true;
        };
      }, [attachment, loadImage, src]);

      const name =
        attachment && typeof attachment.name === 'string' && attachment.name !== ''
          ? attachment.name
          : label;

      if (src) {
        return h(
          'button',
          {
            type: 'button',
            title: name,
            onClick: () => {
              try {
                window.open(src, '_blank', 'noopener,noreferrer');
              } catch {
                /* 弹窗被拦截时保持缩略图 */
              }
            },
            style: {
              margin: 0,
              padding: 0,
              border: '1px solid var(--dsw-alias-border-l1)',
              borderRadius: 8,
              background: 'transparent',
              cursor: 'zoom-in',
              overflow: 'hidden',
              lineHeight: 0,
            },
          },
          h('img', {
            src,
            alt: name,
            loading: 'lazy',
            style: { display: 'block', maxWidth: 240, maxHeight: 180, objectFit: 'cover' },
          }),
        );
      }

      return h(
        'div',
        {
          title: failed ? name : undefined,
          style: {
            width: 120,
            height: 90,
            borderRadius: 8,
            border: '1px dashed var(--dsw-alias-border-l2)',
            background: 'var(--dsw-alias-bg-layer-1)',
            color: 'var(--dsw-alias-label-secondary)',
            fontSize: 12,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          },
        },
        failed ? name : '',
      );
    }

    /** 一行连续的图片块；不参与打字机计时，直接呈现。 */
    function MessageImageGroup({ images, loadImage, label }) {
      return h(
        'div',
        {
          style: {
            display: 'flex',
            flexWrap: 'wrap',
            gap: 8,
            margin: '8px 0',
          },
        },
        images.map((attachment, index) =>
          h(MessageThumb, {
            key: `thumb-${index}`,
            attachment,
            loadImage,
            label,
          }),
        ),
      );
    }

    /** 渲染失败时的纯文本兜底，保证消息内容仍然可见。 */
    function PlainFallback({ node }) {
      const blocks = node && node.data && Array.isArray(node.data.blocks) ? node.data.blocks : [];
      const text = blocks
        .filter((block) => block && block.kind === 'text' && typeof block.text === 'string')
        .map((block) => block.text)
        .join('\n\n');
      return h('div', { style: { ...STYLE_ROOT, whiteSpace: 'pre-wrap' } }, text);
    }

    class RenderGuard extends React.Component {
      constructor(props) {
        super(props);
        this.state = { failed: false };
      }

      static getDerivedStateFromError() {
        return { failed: true };
      }

      componentDidCatch(error) {
        try {
          console.warn('[rainbow-typewriter] render error, falling back to plain text', error);
        } catch {
          /* 忽略日志失败 */
        }
      }

      render() {
        return this.state.failed ? this.props.fallback : this.props.children;
      }
    }

    /** 替换 assistant-step 的渲染器主体。 */
    function AssistantStepView({ node, groupPart, renderSlot, loadImage, t }) {
      const settings = useSettings();
      // 打字机效果是总开关：关闭后粒子、联动曲线、限速、彩虹文字全部停用。
      const masterOn = settings.typewriter;
      const data = (node && node.data) || {};
      const blocks = Array.isArray(data.blocks) ? data.blocks : [];
      const streaming = data.status === 'running';
      const interrupted = data.status === 'interrupted';
      const labels = React.useMemo(
        () => ({
          copy: t('copy'),
          copied: t('copied'),
          code: t('code'),
          reasoning: t('reasoning'),
        }),
        [t],
      );

      const items = [];
      for (let index = 0; index < blocks.length; index += 1) {
        const block = blocks[index];
        if (!block) continue;
        if (groupPart === 'reasoning' && block.kind !== 'reasoning') continue;
        if (groupPart === 'response' && block.kind === 'reasoning') continue;
        if (block.kind === 'text') {
          if (typeof block.text !== 'string' || block.text.trim() === '') continue;
          items.push(
            h(TypewriterMarkdown, {
              key: `text-${index}`,
              text: block.text,
              streaming,
              interrupted,
              labels,
              animate: settings.typewriter,
              particles: masterOn && settings.particles,
              particleCount: settings.particleCount,
              link: masterOn && settings.petLink,
              speedOn: masterOn && settings.speedControl,
              cps: settings.speedCps,
              rainbow: masterOn && settings.rainbowText,
              forceMotion: settings.forceMotion,
            }),
          );
        } else if (block.kind === 'reasoning') {
          if (!settings.reasoning) continue;
          if (typeof block.text !== 'string' || block.text.trim() === '') continue;
          items.push(h(ReasoningBlock, { key: `reason-${index}`, text: block.text, labels, t }));
        } else if (block.kind === 'image') {
          const start = index;
          const group = [block];
          while (
            index + 1 < blocks.length &&
            blocks[index + 1] &&
            blocks[index + 1].kind === 'image'
          ) {
            index += 1;
            group.push(blocks[index]);
          }
          const attachments = group
            .map((entry) => (entry ? entry.attachment : null))
            .filter((attachment) => attachment && typeof attachment === 'object');
          if (attachments.length > 0) {
            items.push(
              h(MessageImageGroup, {
                key: `image-${start}`,
                images: attachments,
                loadImage,
                label: t('image'),
              }),
            );
          }
        }
        // tool-call 由聊天视图的工具行呈现，这里跳过。
      }

      if (items.length === 0 && !interrupted) return null;
      return h(
        'div',
        { className: 'rainbow-typewriter-root' },
        items,
        interrupted
          ? h(
              'span',
              {
                style: {
                  display: 'inline-block',
                  marginTop: 4,
                  color: 'var(--dsw-alias-label-secondary)',
                  fontSize: 12,
                },
              },
              t('stopped'),
            )
          : null,
      );
    }

    /* ------------------------------------------------------------------ *
     * 设置页：注册为设置面板里的独立分区（settings.section），
     * 开关立即作用于正在显示的回复，并持久化到本机 localStorage。
     * ------------------------------------------------------------------ */

    function SettingsSwitch({ checked, onChange, label, disabled }) {
      return h(
        'button',
        {
          type: 'button',
          role: 'switch',
          'aria-checked': checked,
          'aria-label': label,
          'aria-disabled': disabled ? 'true' : undefined,
          disabled: disabled === true,
          onClick: () => {
            if (disabled === true) return;
            onChange(!checked);
          },
          style: {
            position: 'relative',
            flex: '0 0 auto',
            width: 40,
            height: 22,
            padding: 0,
            border: 'none',
            borderRadius: 11,
            cursor: disabled === true ? 'not-allowed' : 'pointer',
            opacity: disabled === true ? 0.45 : 1,
            // 开 = 绿色（success），关 = 灰色（idle），两个状态一眼能分开。
            background: checked
              ? 'var(--dsw-alias-state-success-primary)'
              : 'var(--dsw-alias-state-idle-primary)',
            boxShadow: checked
              ? 'inset 0 0 0 1px rgba(0, 0, 0, 0.08)'
              : 'inset 0 0 0 1px var(--dsw-alias-border-l2)',
            transition: 'background 120ms ease, box-shadow 120ms ease',
          },
        },
        h('span', {
          'aria-hidden': true,
          style: {
            position: 'absolute',
            top: 3,
            left: checked ? 21 : 3,
            width: 16,
            height: 16,
            borderRadius: 8,
            background: '#ffffff',
            boxShadow: '0 1px 2px rgba(0, 0, 0, 0.28)',
            transition: 'left 120ms ease',
          },
        }),
      );
    }

    function SettingsRow({ title, hint, checked, onChange, first, disabled }) {
      return h(
        'div',
        {
          style: {
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 24,
            padding: '14px 16px',
            borderTop: first ? 'none' : '1px solid var(--dsw-alias-border-l2)',
          },
        },
        h(
          'div',
          { style: { minWidth: 0 } },
          h('div', { style: { fontSize: 13, color: 'var(--dsw-alias-label-primary)' } }, title),
          hint
            ? h(
                'div',
                {
                  style: {
                    marginTop: 3,
                    fontSize: 12,
                    lineHeight: 1.6,
                    color: 'var(--dsw-alias-label-secondary)',
                  },
                },
                hint,
              )
            : null,
        ),
        h(SettingsSwitch, { checked, onChange, label: title, disabled }),
      );
    }

    /** 限速滑杆：只在「限速」打开时出现，右侧实时显示当前速度。 */
    function SettingsSliderRow({ title, hint, value, min, max, unit, first, disabled, onChange }) {
      return h(
        'div',
        {
          style: {
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 24,
            padding: '12px 16px 14px',
            borderTop: first ? 'none' : '1px solid var(--dsw-alias-border-l2)',
            background: 'var(--dsw-alias-bg-base)',
            opacity: disabled === true ? 0.45 : 1,
          },
        },
        h(
          'div',
          { style: { minWidth: 0 } },
          h('div', { style: { fontSize: 13, color: 'var(--dsw-alias-label-primary)' } }, title),
          hint
            ? h(
                'div',
                {
                  style: {
                    marginTop: 3,
                    fontSize: 12,
                    lineHeight: 1.6,
                    color: 'var(--dsw-alias-label-secondary)',
                  },
                },
                hint,
              )
            : null,
        ),
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 10, flex: '0 0 auto' } },
          h(
            'span',
            {
              style: {
                minWidth: 62,
                textAlign: 'right',
                fontSize: 12,
                fontVariantNumeric: 'tabular-nums',
                color: 'var(--dsw-alias-label-secondary)',
              },
            },
            String(value) + ' ' + unit,
          ),
          h('input', {
            type: 'range',
            min,
            max,
            step: 1,
            value,
            disabled: disabled === true,
            'aria-label': title,
            'aria-disabled': disabled === true ? 'true' : undefined,
            onChange: (event) => {
              if (disabled === true) return;
              const next = Number(event.target.value);
              if (Number.isFinite(next)) onChange(next);
            },
            style: {
              width: 180,
              accentColor: 'var(--dsw-alias-brand-primary)',
              cursor: disabled === true ? 'not-allowed' : 'pointer',
            },
          }),
        ),
      );
    }

    /** 线条色相行：调色盘取色 + 现有滑杆微调 + 实时曲线预览。 */
    function FlowHueRow({ value, width, opacity, rainbow, disabled, t, onChange }) {
      const locked = disabled === true;
      return h(
        'div',
        {
          style: {
            display: 'flex',
            flexDirection: 'column',
            gap: 0,
            padding: '12px 16px 14px',
            borderTop: '1px solid var(--dsw-alias-border-l2)',
            background: 'var(--dsw-alias-bg-base)',
            opacity: locked ? 0.45 : 1,
          },
        },
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 24 } },
          h(
            'div',
            { style: { minWidth: 0 } },
            h('div', { style: { fontSize: 13, color: 'var(--dsw-alias-label-primary)' } }, t('flowHue')),
            h(
              'div',
              {
                style: {
                  marginTop: 3,
                  fontSize: 12,
                  lineHeight: 1.6,
                  color: 'var(--dsw-alias-label-secondary)',
                },
              },
              t('flowHueHint'),
            ),
          ),
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 10, flex: '0 0 auto' } },
            h('input', {
              type: 'color',
              value: hueToHex(value),
              disabled: locked,
              'aria-label': t('flowColor'),
              'aria-disabled': locked ? 'true' : undefined,
              onChange: (event) => {
                if (locked) return;
                const hue = hexToHue(event.target.value);
                if (hue !== null) onChange(hue);
              },
              style: {
                width: 34,
                height: 26,
                padding: 0,
                border: '1px solid var(--dsw-alias-border-l2)',
                borderRadius: 6,
                background: 'transparent',
                cursor: locked ? 'not-allowed' : 'pointer',
              },
            }),
            h(
              'span',
              {
                style: {
                  minWidth: 48,
                  textAlign: 'right',
                  fontSize: 12,
                  fontVariantNumeric: 'tabular-nums',
                  color: 'var(--dsw-alias-label-secondary)',
                },
              },
              String(value) + '°',
            ),
            h('input', {
              type: 'range',
              min: 0,
              max: 360,
              step: 1,
              value,
              disabled: locked,
              'aria-label': t('flowHue'),
              'aria-disabled': locked ? 'true' : undefined,
              onChange: (event) => {
                if (locked) return;
                const next = Number(event.target.value);
                if (Number.isFinite(next)) onChange(next);
              },
              style: {
                width: 150,
                accentColor: 'var(--dsw-alias-brand-primary)',
                cursor: locked ? 'not-allowed' : 'pointer',
              },
            }),
          ),
        ),
        h(FlowPreview, { hue: value, width, opacity, rainbow, disabled: locked, t }),
      );
    }

    function MagicTypewriterSettings({ t }) {
      const settings = useSettings();
      const petInstalled = petAvailable();
      // 打字机效果是总开关：关掉它，本插件其余设置全部置灰、所有效果停用。
      const masterOn = settings.typewriter;
      // 预览区每点一次「重新播放」就换一个 key，强制 TypewriterMarkdown 从头再来。
      const [preview, setPreview] = React.useState(0);
      const labels = React.useMemo(
        () => ({ copy: t('copy'), copied: t('copied'), code: t('code') }),
        [t],
      );
      return h(
        'div',
        { style: { padding: '4px 2px', maxWidth: 640 } },
        h(
          'div',
          { style: { fontSize: 15, fontWeight: 600, color: 'var(--dsw-alias-label-primary)' } },
          t('settingsTitle'),
        ),
        h(
          'div',
          {
            style: {
              marginTop: 6,
              fontSize: 12,
              lineHeight: 1.7,
              color: 'var(--dsw-alias-label-secondary)',
            },
          },
          t('settingsHint'),
        ),
        h(
          'div',
          {
            style: {
              marginTop: 16,
              borderRadius: 10,
              border: '1px solid var(--dsw-alias-border-l2)',
              background: 'var(--dsw-alias-bg-layer-1)',
              overflow: 'hidden',
            },
          },
          h(SettingsRow, {
            first: true,
            title: t('typewriter'),
            hint: t('typewriterHint'),
            checked: settings.typewriter,
            onChange: (value) => updateSettings({ typewriter: value }),
          }),
          h(SettingsRow, {
            title: t('particles'),
            hint: masterOn ? t('particlesHint') : t('masterOff'),
            checked: settings.particles,
            disabled: !masterOn,
            onChange: (value) => updateSettings({ particles: value }),
          }),
          settings.particles
            ? h(SettingsSliderRow, {
                title: t('particleCount'),
                hint: t('particleCountHint'),
                value: settings.particleCount,
                min: PARTICLE_MIN,
                max: PARTICLE_MAX,
                unit: t('particleUnit'),
                disabled: !masterOn,
                onChange: (value) => updateSettings({ particleCount: value }),
              })
            : null,
          h(SettingsRow, {
            title: t('rainbowText'),
            hint: t('rainbowTextHint'),
            checked: settings.rainbowText,
            disabled: !masterOn,
            onChange: (value) => updateSettings({ rainbowText: value }),
          }),
          h(SettingsRow, {
            title: t('forceMotion'),
            hint: t('forceMotionHint'),
            checked: settings.forceMotion,
            disabled: !masterOn,
            onChange: (value) => updateSettings({ forceMotion: value }),
          }),
          h(SettingsRow, {
            title: t('speed'),
            hint: t('speedHint'),
            checked: settings.speedControl,
            disabled: !masterOn,
            onChange: (value) => updateSettings({ speedControl: value }),
          }),
          settings.speedControl
            ? h(SettingsSliderRow, {
                title: t('speedValue'),
                value: settings.speedCps,
                min: SPEED_MIN,
                max: SPEED_MAX,
                unit: t('cpsUnit'),
                disabled: !masterOn,
                onChange: (value) => updateSettings({ speedCps: value }),
              })
            : null,
          h(SettingsRow, {
            title: t('reasoningLabel'),
            hint: t('reasoningHint'),
            checked: settings.reasoning,
            disabled: !masterOn,
            onChange: (value) => updateSettings({ reasoning: value }),
          }),
          h(SettingsRow, {
            title: t('petLink'),
            hint: petInstalled ? t('petLinkHint') : t('petMissing'),
            checked: petInstalled && settings.petLink,
            disabled: !masterOn || !petInstalled,
            onChange: (value) => updateSettings({ petLink: value, petLinkTouched: true }),
          }),
          h(
            'div',
            {
              style: {
                margin: '2px 0 12px',
                padding: '8px 10px',
                borderRadius: 8,
                borderLeft: '3px solid var(--dsw-alias-state-warn-primary)',
                background: 'var(--dsw-alias-bg-layer-2)',
                color: 'var(--dsw-alias-state-warn-primary)',
                fontSize: 12,
                lineHeight: 1.7,
              },
            },
            t('petDesktopUnsupported'),
          ),
          petInstalled
            ? h(SettingsSliderRow, {
                title: t('flowWidth'),
                hint: masterOn ? (settings.petLink ? undefined : t('flowLocked')) : t('masterOff'),
                value: settings.flowWidth,
                min: FLOW_WIDTH_MIN,
                max: FLOW_WIDTH_MAX,
                unit: 'px',
                disabled: !masterOn || !settings.petLink,
                onChange: (value) => updateSettings({ flowWidth: value }),
              })
            : null,
          petInstalled
            ? h(SettingsSliderRow, {
                title: t('flowOpacity'),
                value: settings.flowOpacity,
                min: FLOW_OPACITY_MIN,
                max: FLOW_OPACITY_MAX,
                unit: '%',
                disabled: !masterOn || !settings.petLink,
                onChange: (value) => updateSettings({ flowOpacity: value }),
              })
            : null,
          petInstalled
            ? h(SettingsRow, {
                title: t('flowRainbow'),
                hint: t('flowRainbowHint'),
                checked: settings.flowRainbow,
                disabled: !masterOn || !settings.petLink,
                onChange: (value) => updateSettings({ flowRainbow: value }),
              })
            : null,
          petInstalled
            ? h(FlowHueRow, {
                value: settings.flowHue,
                width: settings.flowWidth,
                opacity: settings.flowOpacity / 100,
                rainbow: settings.flowRainbow,
                disabled: !masterOn || !settings.petLink,
                t,
                onChange: (value) => updateSettings({ flowHue: value }),
              })
            : null,
        ),
        h(
          'div',
          { style: { marginTop: 12, display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' } },
          h(
            'button',
            {
              type: 'button',
              disabled: !masterOn,
              onClick: () => setPreview((count) => (count === 0 ? 1 : count + 1)),
              style: {
                border: '1px solid var(--dsw-alias-border-l1)',
                borderRadius: 6,
                padding: '5px 12px',
                fontSize: 12,
                color: masterOn ? 'var(--dsw-alias-label-primary)' : 'var(--dsw-alias-label-secondary)',
                background: 'var(--dsw-alias-bg-layer-1)',
                cursor: masterOn ? 'pointer' : 'not-allowed',
                opacity: masterOn ? 1 : 0.5,
              },
            },
            preview === 0 ? t('previewStart') : t('previewReplay'),
          ),
          h(
            'span',
            { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary)' } },
            masterOn ? t('previewHint') : t('masterOff'),
          ),
        ),
        preview > 0
          ? h(
              'div',
              {
                style: {
                  marginTop: 10,
                  borderRadius: 10,
                  border: '1px solid var(--dsw-alias-border-l2)',
                  background: 'var(--dsw-alias-bg-base)',
                  padding: '12px 14px',
                  maxHeight: 320,
                  overflow: 'auto',
                  fontSize: 13,
                  lineHeight: 1.75,
                },
              },
              // 预览只演示打字机与粒子：link 固定 false，避免把桌面宠物也牵进设置页。
              // 预览正文一开始就是完整的，不能走「流式」分支（否则积压步长会瞬间补完），
              // 所以固定 streaming:false + speedOn:true，按 40 字/秒（或用户设定）稳定播放。
              h(TypewriterMarkdown, {
                key: preview,
                fromStart: true,
                text: PREVIEW_TEXT,
                streaming: false,
                labels,
                animate: masterOn,
                particles: masterOn && settings.particles,
                particleCount: settings.particleCount,
                link: false,
                speedOn: true,
                cps: settings.speedControl ? settings.speedCps : 40,
                rainbow: settings.rainbowText,
              }),
            )
          : null,
        h(
          'div',
          {
            style: {
              display: 'flex',
              justifyContent: 'flex-end',
              alignItems: 'center',
              gap: 8,
              marginTop: 12,
            },
          },
          h(
            'button',
            {
              type: 'button',
              onClick: () => {
                // 改名迁移或误操作后，一键回到默认值（联动开关的「表过态」标记也一起清掉）。
                updateSettings({ ...SETTINGS_DEFAULTS });
                petLog('settings reset to defaults');
              },
              style: {
                border: '1px solid var(--dsw-alias-border-l1)',
                borderRadius: 6,
                padding: '4px 10px',
                fontSize: 12,
                color: 'var(--dsw-alias-label-secondary)',
                background: 'transparent',
                cursor: 'pointer',
              },
            },
            t('resetSettings'),
          ),
          h(
            'button',
            {
              type: 'button',
              title: t('clearCacheHint'),
              onClick: clearSettingsCache,
              style: {
                border: '1px solid var(--dsw-alias-border-l1)',
                borderRadius: 6,
                padding: '4px 10px',
                fontSize: 12,
                color: 'var(--dsw-alias-label-secondary)',
                background: 'transparent',
                cursor: 'pointer',
              },
            },
            t('clearCache'),
          ),
        ),
        h(
          'div',
          {
            style: {
              marginTop: 8,
              fontSize: 12,
              lineHeight: 1.7,
              color: 'var(--dsw-alias-label-secondary)',
            },
          },
          t('settingsFoot'),
        ),
      );
    }

    const DICTIONARIES = {
      zh: {
        copy: '复制',
        copied: '已复制',
        code: '代码',
        image: '图片',
        reasoning: '思考过程',
        stopped: '已停止',
        settingsTitle: '彩虹打字机',
        settingsHint: '控制 AI 回复的打字机与粒子效果。偏好保存在本机浏览器（localStorage），不会同步到其它设备。',
        typewriter: '打字机效果',
        typewriterHint: '回复逐字显现；关闭后直接显示完整正文，并同时停用本插件其它效果。',
        particles: '彩色粒子',
        particlesHint: '每个新字符出现时喷出粒子；关闭可减少视觉干扰。',
        particleCount: '粒子数量',
        particleCountHint: '每个字符喷出的粒子数，默认 10；数值越大越绚丽，画布会自动向外扩，避免边缘粒子被裁掉。',
        particleUnit: '个',
        rainbowText: '彩虹文字',
        rainbowTextHint: '让回复正文本身呈现静态的多色彩虹渐变；代码与代码块保持原样，默认关闭。',
        forceMotion: '忽略系统减少动画',
        forceMotionHint:
          '默认开启：即使系统开启了「减少动画」，打字机与粒子也照常播放；关掉后恢复按系统无障碍设置停用（彩虹文字不受影响）。',
        speed: '限制输出速度',
        speedHint: '开启后不论模型输出多快，都按设定速度逐字显现，方便观察打字动画。',
        speedValue: '速度',
        cpsUnit: '字/秒',
        reasoningLabel: '渲染思考过程',
        reasoningHint: '在回复里展示模型的思考过程文字；关闭后不再显示。',
        petLink: '与 DSH-PET 联动',
        petLinkHint: '输出时让桌宠切到「工作状态-忙碌点按」，并从宠物位置牵一条贝塞尔曲线，把文字送到最新字符处。',
        petMissing: '未检测到 DSH-PET：安装并启用桌宠后，这个开关才可用。',
        petDesktopUnsupported:
          '注意：暂不支持 DSH-PET 的桌面模式。线条只会从网页内嵌的宠物出发；桌面上独立显示的宠物不参与联动。',
        petTask: '正在输出回复',
        flowWidth: '线条宽度',
        flowOpacity: '线条不透明度',
        flowRainbow: '彩虹线条',
        flowRainbowHint: '线条沿长度混合多种颜色并缓慢流动；关闭后使用下面的色相。',
        flowHue: '线条色相',
        flowHueHint: '点色块用调色盘取色，或拖动滑杆微调 0–360°；单色线条用该色，彩虹模式下它是渐变起点色。',
        flowColor: '线条颜色',
        flowPreview: '线条预览',
        flowLocked: '先打开上面的「与 DSH-PET 联动」，线条样式才可调整。',
        settingsFoot: '修改立即生效，无需刷新页面；关闭「打字机效果」会停用本插件全部效果并置灰其余开关。',
        masterOff: '先开启上面的「打字机效果」，其余设置才可使用。',
        resetSettings: '恢复默认设置',
        clearCache: '清理本地缓存',
        clearCacheHint: '删除本插件保存在本机浏览器里的全部偏好（含改名前的旧键），并恢复默认值。',
        previewStart: '预览打字机效果',
        previewReplay: '重新播放',
        previewHint: '用一段预填的示例文字，在设置页里实际播放一次打字机与粒子效果（不发送消息、不牵桌面宠物）。',
      },
      en: {
        copy: 'Copy',
        copied: 'Copied',
        code: 'Code',
        image: 'Image',
        reasoning: 'Reasoning',
        stopped: 'Stopped',
        settingsTitle: 'Rainbow-Typewriter',
        settingsHint:
          'Controls the typewriter and particle effects for assistant replies. Preferences are stored in this browser (localStorage) and are not synced across devices.',
        typewriter: 'Typewriter effect',
        typewriterHint: 'Reveal the reply one character at a time; turn off to show the full text immediately.',
        particles: 'Colorful particles',
        particlesHint: 'Burst particles at each new character; turn off to reduce visual noise.',
        particleCount: 'Particle count',
        particleCountHint: 'Particles burst per character, default 10; higher values look denser and the canvas expands outward so edge sparks are not clipped.',
        particleUnit: 'pcs',
        rainbowText: 'Rainbow text',
        rainbowTextHint: 'Tint the reply text with a static multi-hue rainbow gradient; code and code blocks keep the normal theme color. Off by default.',
        forceMotion: 'Ignore reduced motion',
        forceMotionHint:
          'On by default: the typewriter and particles keep playing even when the system asks for reduced motion. Turn it off to follow the system accessibility setting again (rainbow text is unaffected).',
        speed: 'Limit output speed',
        speedHint: 'Reveal the reply at the selected speed no matter how fast the model streams, so the animation is easy to watch.',
        speedValue: 'Speed',
        cpsUnit: 'chars/s',
        reasoningLabel: 'Render reasoning text',
        reasoningHint: 'Show the reasoning process text inside replies; turn off to hide it.',
        petLink: 'Link with DSH-PET',
        petLinkHint:
          'While replying, put the desktop pet into its "working" animation and fly characters along a Bézier curve from the pet to the newest glyph.',
        petMissing: 'DSH-PET not detected: install and enable the desktop pet to use this switch.',
        petDesktopUnsupported:
          'Note: DSH-PET desktop mode is not supported yet. Lines only start from pets embedded in the page; pets shown in their own desktop window are ignored.',
        petTask: 'Typing a reply',
        flowWidth: 'Line width',
        flowOpacity: 'Line opacity',
        flowRainbow: 'Rainbow line',
        flowRainbowHint: 'Blend multiple hues along the line and let them drift; turn off to use the single hue below.',
        flowHue: 'Line hue',
        flowHueHint: 'Click the swatch to pick a color, or drag the slider to fine-tune 0–360°; the solid line uses it and rainbow mode starts its gradient there.',
        flowColor: 'Line color',
        flowPreview: 'Line preview',
        flowLocked: 'Turn on the DSH-PET link above to adjust the line style.',
        settingsFoot: 'Changes apply immediately; turning off the typewriter disables every other effect and greys out these switches.',
        masterOff: 'Turn on the typewriter effect above to use the other settings.',
        resetSettings: 'Reset to defaults',
        clearCache: 'Clear local cache',
        clearCacheHint: 'Delete every preference this plugin saved in this browser (including the pre-rename key) and go back to the defaults.',
        previewStart: 'Preview typewriter',
        previewReplay: 'Replay',
        previewHint: 'Play the typewriter and particle effects with pre-filled sample text right here, without sending a message or involving the desktop pet.',
      },
    };

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        petLog('boot v3 (pet link)');
        // 把真正生效的设置打进日志：改名迁移后如果总开关/粒子是关的，一眼就能看出来。
        petLog(
          'settings typewriter=' +
            String(settingsState.typewriter) +
            ' particles=' +
            String(settingsState.particles) +
            ' count=' +
            String(settingsState.particleCount) +
            ' petLink=' +
            String(settingsState.petLink) +
            ' touched=' +
            String(settingsState.petLinkTouched) +
            ' speed=' +
            String(settingsState.speedControl) +
            ' rainbow=' +
            String(settingsState.rainbowText) +
            ' motion=' +
            String(settingsState.forceMotion),
        );
        ctx.effect(() => ctx.locale.register(NS, DICTIONARIES));

        // 桌宠只读服务。
        // dsh-pet 的客户端半边 provide；这里惰性探测，装上就自动可用。
        ctx.effect(() => {
          petProbe = () => ctx.get('petApi7340');
          probePetHttp();
          const timer = window.setTimeout(() => {
            const api = petService();
            petLog(
              'petApi7340 ' +
                (api ? 'detected' : 'missing') +
                ', pets ' +
                String(petPoints().length) +
                ', http ' +
                String(petHttp),
            );
            // 装了宠物、用户又没明确表过态时，第一次自动打开联动，省得还要找开关。
            if (petAvailable() && !petLinkExplicit()) {
              updateSettings({ petLink: true });
              petLog('petLink auto-enabled');
            }
          }, 2500);
          return () => {
            window.clearTimeout(timer);
            petProbe = null;
            petBusyCount = 0;
            if (petBusyTimer !== null) {
              window.clearInterval(petBusyTimer);
              petBusyTimer = null;
            }
            if (petReleaseTimer !== null) {
              window.clearTimeout(petReleaseTimer);
              petReleaseTimer = null;
            }
          };
        });
        let translate;
        try {
          const bound = ctx.locale.bind(NS);
          translate = typeof bound === 'function' ? bound : (key) => DICTIONARIES.zh[key] || key;
        } catch {
          translate = (key) => DICTIONARIES.zh[key] || key;
        }

        function MagicTypewriterAssistantView(props) {
          const content = h(AssistantStepView, { ...props, t: translate });
          return h(RenderGuard, { fallback: h(PlainFallback, { node: props.node }) }, content);
        }

        petTask = translate('petTask');

        // 对外接口：文字传输线的开关与起点，供其它插件或页面脚本调用。
        // 服务名与包名一致，第三方用 ctx.get('rainbow-typewriter') 取。
        try {
          ctx.provide(FLOW_API_NAME, flowApi);
        } catch (error) {
          petLog('flow api unavailable: ' + (error && error.message ? error.message : String(error)));
        }
        ctx.effect(() => {
          try {
            window.__rainbowTypewriter = flowApi;
          } catch (error) {
            petLog('window flow api unavailable: ' + (error && error.message ? error.message : String(error)));
          }
          return () => {
            flowWatchers.clear();
            try {
              delete window.__rainbowTypewriter;
            } catch {
              window.__rainbowTypewriter = undefined;
            }
          };
        });

        // 接管内置 assistant-step 渲染器。若目标 DSH 的内置占用优先级变化（或该槽不再支持替换），
        // 注册会抛错；这里兜住，保证插件其余部分（设置页、locale）仍能加载，只是不接管渲染。
        ctx.slots.inject('conversation.chat.node', () => {
          try {
            return ctx.slots.register(
              {
                name: 'conversation.chat.node',
                key: 'assistant-step',
                // 内置渲染器占 priority 0；keyed slot 同名必须用不同优先级。
                // 数值最低者渲染，所以用 -100 接管 assistant-step。
                priority: -100,
              },
              MagicTypewriterAssistantView,
            );
          } catch (error) {
            petLog('assistant-step unavailable: ' + (error && error.message ? error.message : String(error)));
            return undefined;
          }
        });

        // 设置面板里的独立分区：标签用函数形式，跟随界面语言切换。
        ctx.slots.inject('settings.section', () => {
          try {
            return ctx.slots.register(
              {
                name: 'settings.section',
                id: 'rainbow-typewriter',
                order: 60,
                label: () => translate('settingsTitle'),
              },
              function MagicTypewriterSettingsView(props) {
                void props;
                return h(MagicTypewriterSettings, { t: translate });
              },
            );
          } catch (error) {
            petLog('settings.section unavailable: ' + (error && error.message ? error.message : String(error)));
            return undefined;
          }
        });

        // 文字传输层：shell.overlay 是全屏覆盖层（桌宠也挂在这里），坐标即视口坐标。
        ctx.slots.inject('shell.overlay', () => {
          try {
            return ctx.slots.register(
              { name: 'shell.overlay', id: 'rainbow-typewriter-flow', order: 1200 },
              FlowOverlay,
            );
          } catch (error) {
            petLog('shell.overlay unavailable: ' + (error && error.message ? error.message : String(error)));
            return undefined;
          }
        });
      },
    };
  },
});
