// The live board and the three live sections. No libraries and no network calls: every agent, reply and job here is scripted.
{
  const $ = (s, e = document) => e.querySelector(s),
    $$ = (s, e = document) => [...e.querySelectorAll(s)],
    calm = matchMedia('(prefers-reduced-motion:reduce)');
  const mk = (t, c, x) => {
    const e = document.createElement(t);
    if (c) e.className = c;
    if (x != null) e.textContent = x;
    return e;
  };
  const icon = (d) => {
    const t = document.createElement('template');
    t.innerHTML = `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;
    return t.content.firstChild;
  };
  const btn = (c, x, f) => {
    const b = mk('button', c, x);
    b.type = 'button';
    b.addEventListener('click', f);
    return b;
  };
  // One clock for every scene. It only runs for scenes on screen; what plays by itself stops at the first touch.
  const scenes = [];
  let still = false;
  const scene = (el, play) => {
    const s = {
      el,
      q: [],
      on: false,
      auto: !calm.matches,
      later: (t, f) => s.q.push({ t, f }),
      self: (t, f) => s.q.push({ t, f, a: 1 }),
      say: (x) => {
        if (!s.auto) $('.sr', el).textContent = x;
      },
      touch() {
        if (!s.auto && el.classList.contains('touched')) return;
        s.auto = false;
        s.q = s.q.filter((j) => !j.a);
        el.classList.add('touched');
        if (s.onTouch) s.onTouch();
      },
      // Whoever starts it over clears the queue first: `fresh` may have put work in it by now.
      loop() {
        s.auto = !calm.matches && !el.classList.contains('touched');
        if (s.auto) play();
      },
    };
    scenes.push(s);
    el.scene = s;
    return s;
  };
  const eye = new IntersectionObserver(
    (es) =>
      es.forEach((e) => {
        e.target.classList.toggle('on', e.isIntersecting);
        if (e.target.scene) e.target.scene.on = e.isIntersecting;
      }),
    { threshold: 0.12 },
  );
  $$('[data-scene]').forEach((e) => eye.observe(e));
  setInterval(() => {
    if (document.hidden) return;
    for (const s of scenes)
      if (s.on && !(still && s.auto)) {
        const due = [];
        s.q = s.q.filter((j) => (j.t -= 100) > 0 || (due.push(j), false));
        due.forEach((j) => j.f());
      }
  }, 100);
  calm.addEventListener('change', () => {
    if (calm.matches) scenes.forEach((s) => s.touch());
  });
  // tiles
  const WORD = {
    idle: 'Idle',
    starting: 'Working',
    thinking: 'Thinking',
    working: 'Working',
    permission: 'Permission',
    needs: 'Needs you',
    done: 'Done',
  };
  const FACE = {
    idle: 'idle',
    starting: 'starting',
    thinking: 'thinking',
    working: 'writing',
    permission: 'needs-permission',
    needs: 'needs-permission',
    done: 'done',
  };
  const kind = (t) => $('use', t).getAttribute('href').slice(1).split('-')[0];
  const set = (t, st, line, face, ms) => {
    t.dataset.s = st === 'starting' ? 'working' : st;
    $('use', t).setAttribute('href', `#${kind(t)}-${face || FACE[st]}`);
    $('.pw', t).textContent = WORD[st];
    const l = $('.pl', t);
    l.textContent = line;
    l.classList.toggle('mono', st === 'permission');
    t.classList.remove('busy');
    if (ms) {
      void t.offsetWidth;
      t.style.setProperty('--d', ms + 'ms');
      t.classList.add('busy');
    }
  };
  const pill = (p, n) => {
    p.dataset.n = n;
    $('span', p).textContent = n ? `${n} need${n === 1 ? 's' : ''} you` : 'Nothing needs you';
  };
  const settle = (li, pop) => {
    li.classList.add('out');
    $$('button', li).forEach((b) => (b.disabled = true));
    const n = $$('li:not(.out)', pop).length;
    setTimeout(() => {
      li.remove();
      if (!n) $('.none', pop).hidden = false;
    }, 260);
    return n;
  };
  // the pointer that shows what to press while a section plays by itself
  const point = (s, to, f) => {
    const c = $('.cur', s.el),
      a = s.el.getBoundingClientRect(),
      b = to.getBoundingClientRect();
    c.classList.add('see');
    c.style.transform = `translate(${b.left - a.left + b.width * 0.55}px,${b.top - a.top + b.height * 0.5}px)`;
    s.self(1000, () => {
      to.classList.add('down');
      s.self(300, () => {
        to.classList.remove('down');
        f();
      });
    });
  };
  const hide = (s) => $('.cur', s.el).classList.remove('see');

  /* the board at the top */
  {
    const el = $('#live .frame'),
      view = $('.view', el),
      world = $('.world', el),
      sheet = $('.sheet', el),
      shade = $('.shade', el),
      P = $('.pill', el),
      pop = $('.pop', el);
    const start = world.innerHTML,
      startPop = pop.innerHTML,
      clone = $('.pt', world).cloneNode(true);
    let cam = { x: 14, y: 84, s: 1 },
      wires = [],
      crew = 0,
      made = 0,
      chats,
      open = null,
      back = null,
      replies = 0;
    const T = (id) => $(`.pt[data-id="${id}"]`, world),
      pos = (t) => [+t.style.getPropertyValue('--x'), +t.style.getPropertyValue('--y')];
    const put = (t, x, y) => {
      t.style.setProperty('--x', Math.round(x));
      t.style.setProperty('--y', Math.round(y));
      draw();
    };
    const draw = () => {
      const v = $('.wires', world);
      while (v.childNodes.length < wires.length) v.append(document.createElementNS('http://www.w3.org/2000/svg', 'path'));
      wires.forEach(([a, b], i) => {
        const [x, y] = pos(T(a)),
          [u, w] = pos(T(b)),
          l = u < x,
          x1 = x + (l ? 0 : 236),
          x2 = u + (l ? 236 : 0),
          y1 = y + 66,
          y2 = w + 66,
          m = (x1 + x2) / 2,
          h = l ? 7 : -7;
        v.childNodes[i].setAttribute('d', `M${x1} ${y1}C${m} ${y1} ${m} ${y2} ${x2} ${y2}m${h} -5l${-h} 5l${h} 5`);
      });
    };
    const look = (c, ms) => {
      cam = c;
      const W = view.clientWidth,
        H = view.clientHeight;
      cam.s = Math.max(0.3, Math.min(1.8, cam.s));
      cam.x = Math.max(W / 2 - 1700 * cam.s, Math.min(W / 2 + 500 * cam.s, cam.x));
      cam.y = Math.max(H / 2 - 1500 * cam.s, Math.min(H / 2 + 500 * cam.s, cam.y));
      world.classList.toggle('fly', !!ms && !calm.matches);
      if (ms) world.style.setProperty('--fly', ms + 'ms');
      world.style.transform = `translate(${cam.x}px,${cam.y}px) scale(${cam.s})`;
      $('output', el).textContent = Math.round(cam.s * 100) + '%';
    };
    const home = (ms) => look({ x: view.clientWidth < 700 ? 0 : 16, y: 84, s: 1 }, ms);
    const frame = (x, y, w, h, ms, max = 1) => {
      const W = view.clientWidth - 24,
        H = view.clientHeight - 146,
        s = Math.min(max, W / w, H / h);
      look({ s, x: 12 + (W - w * s) / 2 - x * s, y: 76 + (H - h * s) / 2 - y * s }, ms);
    };
    const fit = (ms) => {
      let r = 1224,
        b = 728;
      $$('.pt', world).forEach((t) => {
        const [x, y] = pos(t);
        r = Math.max(r, x + 240);
        b = Math.max(b, y + 136);
      });
      frame(-4, -18, r + 8, b + 22, ms);
    };
    const zoom = (k, cx = view.clientWidth / 2, cy = view.clientHeight / 2, ms) => {
      const s = Math.max(0.3, Math.min(1.8, cam.s * k)),
        q = s / cam.s;
      look({ s, x: cx - (cx - cam.x) * q, y: cy - (cy - cam.y) * q }, ms);
    };
    const show = (t, ms = 600) => {
      const [x, y] = pos(t),
        W = view.clientWidth,
        H = view.clientHeight,
        l = cam.x + x * cam.s,
        p = cam.y + y * cam.s,
        w = 236 * cam.s,
        h = 132 * cam.s;
      let { x: cx, y: cy } = cam;
      if (l < 10) cx += 10 - l;
      else if (l + w > W - 10) cx -= l + w - W + 10;
      if (p < 76) cy += 76 - p;
      else if (p + h > H - 76) cy -= p + h - H + 76;
      if (cx !== cam.x || cy !== cam.y) look({ x: cx, y: cy, s: cam.s }, ms);
    };

    // what each agent has said so far. u: you, a: the agent, s: its steps, n: an agent it started, p: a permission
    const st = (sum, ...rows) => ['s', `${rows.length} step${rows.length === 1 ? '' : 's'}`, sum, rows];
    const talk = () => ({
      lead: [
        ['u', 'Get the launch ready'],
        ['a', 'It’s a post, a demo and that signup bug. That’s three jobs, so I’d start an agent for each. Shall I?'],
        ['c'],
      ],
      refunds: [
        ['u', 'Some people get refunded twice. Can you stop it?'],
        st('1 edit in 1 file', ['Read', 'src/refunds.ts', '84 lines'], ['Edit', 'src/refunds.ts', '+6 −2']),
        ['a', 'Found it. A retry sends the refund again, so I’ve made it check first. I’d like to run the tests.'],
        ['p'],
      ],
      search: [
        ['u', 'Search feels slow. Speed it up?'],
        st('2 searches', ['Read', 'src/search/index.ts', '120 lines'], ['Grep', 'buildIndex', '4 found']),
        ['a', 'It builds the whole index on every visit. I’m building a smaller one, once.'],
      ],
      login: [
        ['u', 'It logs me out as soon as I log in'],
        st('1 file read', ['Read', 'src/session.ts', '61 lines']),
        ['a', 'Odd. Something clears the session twice. I’m working out what.'],
      ],
      guide: [
        ['u', 'Write a guide for new people'],
        st('2 files read', ['Read', 'docs/old-guide.md', '210 lines'], ['Read', 'README.md', '96 lines']),
        ['a', 'The old one skips the setup. I’ll start there.'],
      ],
      links: [
        ['u', 'Fix the dead links in the docs'],
        st('9 edits in 5 files · 1 run', ['Grep', 'http', '142 found'], ['Edit', 'docs/', '+9 −9'], ['Bash', 'npm run links', 'all fine']),
        ['a', 'Done. Nine links fixed, and the check passes.'],
      ],
      icons: [['u', 'Make the new icons'], st('18 files written', ['Write', 'icons/', '18 files']), ['a', 'Eighteen done. Six to go.']],
      colours: [
        ['u', 'Use the same blue everywhere'],
        st('7 edits in 7 files', ['Edit', 'styles/', '+7 −7']),
        ['a', 'There were four blues. Now there’s one. It’s ready for review.'],
      ],
      nightly: [
        ['u', 'Check everything still works each night'],
        ['a', 'All fine last night. I’m paused, so I’m not using anything. Send me a message to wake me up.'],
      ],
      notes: [
        ['u', 'Write the release notes'],
        st('1 run', ['Bash', 'git log --oneline', '38 lines']),
        ['a', 'Thirty-eight changes. I’m picking out the ones people will notice.'],
      ],
      tag: [['u', 'Check the build'], st('1 run', ['Bash', 'npm test', '12 passed']), ['a', 'Done. All 12 tests pass.']],
    });
    const say = (id, ...m) => {
      chats[id].push(...m);
      if (open === id) paint();
    };
    const change = (t, ...a) => {
      set(t, ...a);
      if (open === t.dataset.id) head();
    };

    const steps = (sum, n, rows) => {
      const d = mk('details'),
        s = mk('summary', '', n);
      s.append(mk('span', '', sum));
      const u = mk('ul');
      rows.forEach((r) => {
        const l = mk('li', '', r[0]);
        l.append(mk('code', '', r[1]), mk('em', '', r[2]));
        u.append(l);
      });
      d.append(s, u);
      return d;
    };
    const piece = (id, m) => {
      if (m[0] === 'u') return mk('p', 'u', m[1]);
      if (m[0] === 'a') return mk('p', '', m[1]);
      if (m[0] === 's') return steps(m[2], m[1], m[3]);
      if (m[0] === 't') {
        const t = mk('div', 'ty');
        t.append(mk('i'), mk('i'), mk('i'));
        return t;
      }
      if (m[0] === 'n') {
        const d = mk('div', 'na');
        d.append(mk('span', '', 'New agent'), mk('b', '', m[1]), mk('em', '', 'started'));
        return d;
      }
      if (m[0] === 'c') {
        if (crew) return mk('p', 'u', 'Yes, go for it');
        const d = mk('p', 'ab al');
        d.append(
          btn('allow', 'Start a crew', () => {
            s.touch();
            runCrew();
          }),
        );
        return d;
      }
      const d = mk('div', 'pc');
      if (m[1]) return mk('p', 'u', m[1] === 'Allow' ? 'Allowed' : 'Denied');
      const p = mk('p', '', 'Wants to use ');
      p.append(mk('b', '', 'Bash'));
      const r = mk('p', 'ab');
      r.append(
        btn('deny', 'Deny', () => answer('Deny')),
        btn('allow', 'Allow', () => answer('Allow')),
      );
      d.append(p, mk('code', 'cmd', 'pnpm test refunds'), r);
      return d;
    };
    const paint = () => {
      const l = $('.log', sheet),
        had = l.contains(document.activeElement);
      l.replaceChildren(...chats[open].map((m) => piece(open, m)));
      l.scrollTop = l.scrollHeight;
      if (had) $('h3', sheet).focus({ preventScroll: true });
    };
    const head = () => {
      const t = T(open);
      $('.port use', sheet).setAttribute('href', $('use', t).getAttribute('href'));
      $('.st8', sheet).textContent = $('.pw', t).textContent;
    };
    const block = (on) => [view, ...$$('.tb,.zb,.pop', el)].forEach((e) => (e.inert = on));
    const close = () => {
      if (sheet.hidden) return;
      sheet.hidden = shade.hidden = true;
      open = null;
      block(false);
      const b = back && back.isConnected ? back : view;
      b.focus({ preventScroll: true });
    };
    const shut = () => {
      pop.hidden = true;
      P.setAttribute('aria-expanded', 'false');
    };
    const lift = (name, title) => {
      back = back && !sheet.hidden ? back : document.activeElement;
      shut();
      sheet.className = 'sheet' + name;
      sheet.setAttribute('aria-label', title);
      const h = mk('header'),
        t = mk('h3', '', title),
        x = btn('x', null, close);
      t.tabIndex = -1;
      x.setAttribute('aria-label', 'Close');
      x.append(icon('M6 6l12 12M18 6L6 18'));
      h.append(t, x);
      sheet.replaceChildren(h);
      sheet.hidden = shade.hidden = false;
      block(true);
      return h;
    };
    const openAgent = (id) => {
      const t = T(id),
        name = $('.pn', t).textContent,
        h = lift('', name);
      open = id;
      h.prepend($('.port', t).cloneNode(true));
      $('h3', h).after(mk('span', 'st8'));
      const log = mk('div', 'log'),
        f = mk('form', 'msg'),
        r = mk('div'),
        i = mk('input'),
        b = mk('button');
      log.tabIndex = 0;
      log.setAttribute('role', 'log');
      log.setAttribute('aria-label', 'Chat');
      i.type = 'text';
      i.maxLength = 200;
      i.autocomplete = 'off';
      i.placeholder = `Message ${name}…`;
      i.setAttribute('aria-label', `Message ${name}`);
      i.enterKeyHint = 'send';
      b.setAttribute('aria-label', 'Send');
      b.append(icon('M12 19V5M6 11l6-6 6 6'));
      r.append(i, b);
      f.append(r, mk('small', '', 'A demo, so the replies are scripted.'));
      f.addEventListener('submit', (e) => {
        e.preventDefault();
        const v = i.value.trim();
        if (v) {
          i.value = '';
          send(id, v);
        }
      });
      sheet.append(log, f);
      head();
      paint();
      $('h3', h).focus({ preventScroll: true });
    };
    const typing = (id) => say(id, ['t']),
      typed = (id) => {
        chats[id] = chats[id].filter((m) => m[0] !== 't');
      };
    const send = (id, v) => {
      const t = T(id);
      say(id, ['u', v]);
      typing(id);
      if (t.dataset.s === 'permission')
        return s.later(900, () => {
          typed(id);
          say(id, ['a', t.dataset.s === 'permission' ? 'Will do. I still need a yes or no on that command first.' : 'Will do.']);
        });
      if (id === 'lead' && !crew)
        return s.later(900, () => {
          typed(id);
          if (crew) say(id, ['a', 'Got it. I’ll tell the crew.']);
          else say(id, ['a', 'Got it. Want me to start the crew?'], ['c']);
        });
      const n = (t.job = (t.job || 0) + 1),
        r = [
          ['On it. I’ll have a look first.', 'Done. It was a small change, and the tests pass.'],
          ['Good idea. Give me a sec.', 'That’s in. All the tests still pass.'],
          ['Sure, I’ll do that now.', 'All done. Have a look when you get a minute.'],
        ][replies++ % 3];
      change(t, 'thinking', 'Reading your message');
      s.later(1100, () => {
        if (t.job !== n) return;
        typed(id);
        say(id, ['a', r[0]], ['t']);
        change(t, 'working', 'On your last message', 'writing', 3000);
      });
      s.later(4200, () => {
        if (t.job !== n) return;
        typed(id);
        say(id, st('1 edit in 1 file · 1 run', ['Edit', 'src/app.ts', '+4 −1'], ['Bash', 'npm test', '12 passed']), ['a', r[1]]);
        change(t, 'done', r[1]);
        s.say(`${$('.pn', t).textContent}: done`);
      });
    };
    const answer = (a) => {
      const t = T('refunds');
      if (t.dataset.s !== 'permission') return;
      const m = chats.refunds.find((m) => m[0] === 'p');
      m[1] = a;
      const li = $('li', pop);
      if (li) settle(li, pop);
      pill(P, 0);
      $('.pa', t)?.remove();
      const n = (t.job = 1);
      if (a === 'Allow') {
        change(t, 'working', 'Running the tests', 'testing', 3000);
        say('refunds', ['a', 'Thanks. Running them now.']);
        s.later(3000, () => {
          if (t.job !== n) return;
          change(t, 'done', 'Done. No more double refunds');
          say('refunds', st('1 run', ['Bash', 'pnpm test refunds', '9 passed']), ['a', 'Done. All 9 tests pass, and nobody gets paid twice.']);
        });
      } else {
        change(t, 'thinking', 'Fine, I’ll check it another way');
        say('refunds', ['a', 'No problem, I won’t run it. I’ll read through the change again instead.']);
        s.later(2600, () => {
          if (t.job !== n) return;
          change(t, 'done', 'Done. Checked by reading, not run');
          say('refunds', ['a', 'Done. It looks right to me, but the tests haven’t been run.']);
        });
      }
      s.say(`Stop double refunds: ${a === 'Allow' ? 'allowed' : 'denied'}`);
    };
    const add = (id, name, x, y, line, bot = 'bean') => {
      const t = clone.cloneNode(true);
      t.dataset.id = id;
      t.dataset.s = 'idle';
      $('.pa', t)?.remove();
      $('.pn', t).textContent = name;
      $('use', t).setAttribute('href', `#${bot}-starting`);
      world.append(t);
      put(t, x, y);
      set(t, 'starting', line);
      t.classList.add('pop1');
      return t;
    };
    const CREW = [
      [
        'post',
        'Write the launch post',
        'bean',
        ['Drafting the post', 'writing'],
        'Done. Post’s ready to read',
        5200,
        ['Write', 'post.md', '64 lines'],
      ],
      ['demo', 'Record the demo', 'block', ['Setting up the demo', 'testing'], 'Done. Ninety seconds long', 6800, ['Bash', 'npm run demo', '90 s']],
      [
        'signup',
        'Fix the signup bug',
        'bean',
        ['Trying a few emails', 'testing'],
        'Done. It was a plus sign',
        8200,
        ['Edit', 'src/signup.ts', '+3 −1'],
      ],
    ];
    const runCrew = () => {
      if (crew) return;
      crew = 1;
      const t = T('lead'),
        [x, y] = pos(t);
      $('.pa', t)?.remove();
      change(t, 'working', 'Starting three agents', 'running', 9600);
      chats.lead = chats.lead.filter((m, i, a) => m[0] !== 'c' || i === a.findIndex((k) => k[0] === 'c'));
      say('lead', ['a', 'On it. I’ll start three agents.']);
      if (view.clientWidth < 700) frame(x - 4, y - 22, 510, 448, 900);
      else look({ x: cam.x, y: cam.y, s: cam.s });
      CREW.forEach(([id, name, bot, go, end, ms, step], i) =>
        s.later(400 + i * 700, () => {
          const n = add(id, name, x + (view.clientWidth < 700 ? 266 : 316), y + i * 152, 'Starting…', bot);
          chats[id] = [
            ['u', `${name}, please. Tell me when it’s done.`],
            ['a', go[0] + '.'],
          ];
          wires.push(['lead', id]);
          draw();
          say('lead', ['n', name]);
          change(t, 'working', `Started ${i + 1} of 3`, 'running');
          const j = (n.job = 1),
            live = () => n.job === j && n.isConnected;
          s.later(1100, () => live() && change(n, 'working', go[0], go[1], ms - 1100));
          s.later(ms, () => {
            if (!live()) return;
            change(n, 'done', end);
            say(id, st('1 change', step), ['a', end + '.']);
          });
        }),
      );
      s.later(10000, () => {
        change(t, 'done', 'All three are back. Ready to go');
        say('lead', ['a', 'All three are back. The post, the demo and the fix are ready for you.']);
        s.say('The crew has finished');
      });
    };
    const spot = () => {
      const all = $$('.pt', world).map(pos),
        free = ([x, y]) => all.every(([u, v]) => Math.abs(u - x) >= 240 || Math.abs(v - y) >= 136);
      for (const p of [
        [20, 344],
        [20, 776],
        [336, 776],
        [652, 776],
        [968, 776],
        [20, 928],
        [336, 928],
        [652, 928],
        [968, 928],
      ])
        if (free(p)) return p;
      return [1284, 100 + (made % 5) * 152];
    };
    const newAgent = (job) => {
      const id = 'new' + ++made,
        name = job.split('\n')[0].trim().slice(0, 60),
        [x, y] = spot(),
        t = add(id, name || 'New agent', x, y, 'Starting…', made % 2 ? 'bean' : 'block');
      chats[id] = name ? [['u', job.trim()]] : [];
      show(t);
      if (!name)
        return (
          s.later(900, () => {
            change(t, 'idle', 'Waiting for a job');
            say(id, ['a', 'Hi. What shall I do?']);
          }),
          t
        );
      const j = (t.job = 1),
        ok = () => t.job === j && t.isConnected;
      s.later(1000, () => {
        if (ok()) {
          change(t, 'thinking', 'Reading the code');
          say(id, ['a', 'I’ll read the code first, then change it and run the tests.']);
        }
      });
      s.later(2800, () => ok() && change(t, 'working', 'Making the change', 'writing', 2700));
      s.later(4400, () => ok() && change(t, 'working', 'Running the tests', 'testing'));
      s.later(5600, () => {
        if (ok()) {
          change(t, 'done', 'Done. All 12 tests pass');
          say(
            id,
            st('1 edit in 1 file · 1 run', ['Read', 'src/app.ts', '62 lines'], ['Edit', 'src/app.ts', '+8 −3'], ['Bash', 'npm test', '12 passed']),
            ['a', 'Done. All 12 tests pass.'],
          );
          s.say(`${name}: done`);
        }
      });
      return t;
    };
    const askNew = () => {
      lift(' ask', 'New agent');
      const b = mk('div', 'bd'),
        l = mk('label', '', 'Task'),
        a = mk('textarea'),
        c = mk('div', 'chips'),
        f = mk('div', 'ft');
      a.id = l.htmlFor = 'task';
      a.maxLength = 200;
      a.placeholder = 'What should it do?';
      ['Add a dark mode', 'Find the slow page', 'Tidy the readme'].forEach((x) =>
        c.append(
          btn('', x, () => {
            a.value = x;
            a.focus();
          }),
        ),
      );
      const go = () => {
        const v = a.value;
        close();
        const t = newAgent(v);
        $('.pn', t).focus({ preventScroll: true });
      };
      a.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          go();
        }
      });
      b.append(l, a, c);
      f.append(btn('', 'Cancel', close), btn('pri', 'Start', go));
      if (made >= 10) {
        b.replaceChildren(mk('p', '', 'That’s plenty for a demo. Reset the board to start more.'));
        f.lastChild.remove();
      }
      sheet.append(b, f);
      (made >= 10 ? f.firstChild : a).focus({ preventScroll: true });
    };
    const reset = (ms) => {
      close();
      s.q = [];
      world.innerHTML = start;
      pop.innerHTML = startPop;
      shut();
      pill(P, 1);
      wires = [];
      crew = made = replies = 0;
      chats = talk();
      home(ms);
    };

    const s = scene(el, () => {
      const small = view.clientWidth < 700;
      s.self(1800, runCrew);
      s.self(12200, () => {
        if (small) home(1100);
        s.self(small ? 1300 : 300, () => {
          newAgent('Find the slow page');
        });
      });
      s.self(20500, () => fit(1800));
      s.self(25500, () => {
        world.classList.remove('fly');
        reset(900);
        s.loop();
      });
    });
    chats = talk();
    if (view.clientWidth) home();
    if (s.auto) s.loop();
    else el.classList.add('touched');
    let wide = innerWidth;
    addEventListener('resize', () => {
      if (Math.abs(innerWidth - wide) > 60) {
        wide = innerWidth;
        home();
      }
    });

    // pressing things
    let quiet = false;
    el.addEventListener(
      'click',
      (e) => {
        if (quiet) {
          quiet = false;
          e.stopPropagation();
          e.preventDefault();
        }
      },
      true,
    );
    el.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (e.target === shade) return close();
      if (!b || sheet.contains(b)) {
        if (!b && view.contains(e.target)) shut();
        return;
      }
      const d = b.dataset.do;
      if (d !== 'still') s.touch();
      if (d === 'new') askNew();
      else if (d === 'reset') reset(500);
      else if (d === 'in') zoom(1.25, undefined, undefined, 250);
      else if (d === 'out') zoom(0.8, undefined, undefined, 250);
      else if (d === 'fit') fit(700);
      else if (d === 'still') {
        still = !still;
        document.body.classList.toggle('still', still);
        b.setAttribute('aria-pressed', still);
      } else if (b === P) {
        pop.hidden = !pop.hidden;
        P.setAttribute('aria-expanded', !pop.hidden);
      } else if (b.dataset.ans) {
        answer(b.dataset.ans);
        P.focus({ preventScroll: true });
      } else if (b.dataset.act === 'crew') {
        const t = b.closest('.pt');
        runCrew();
        $('.pn', t).focus({ preventScroll: true });
      } else if (b.closest('.pt')) {
        const t = b.closest('.pt');
        $('.pn', t).focus({ preventScroll: true });
        openAgent(t.dataset.id);
      }
    });
    el.addEventListener('keydown', (e) => {
      s.touch();
      if (e.key === 'Escape') {
        if (!sheet.hidden) close();
        else if (!pop.hidden) {
          shut();
          P.focus();
        }
        return;
      }
      if (e.key === 'Tab' && !sheet.hidden) {
        const f = $$('button,input,textarea,summary,[tabindex="0"]', sheet).filter((x) => !x.disabled),
          i = f.indexOf(document.activeElement);
        if (e.shiftKey && i <= 0) {
          e.preventDefault();
          f.at(-1).focus();
        } else if (!e.shiftKey && i === f.length - 1) {
          e.preventDefault();
          f[0].focus();
        }
        return;
      }
      const k = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
      if (!k || !view.contains(e.target)) return;
      e.preventDefault();
      const t = e.target.closest('.pt');
      if (t) {
        const [x, y] = pos(t);
        put(t, x + k[0] * 20, y + k[1] * 20);
        show(t, 0);
      } else look({ x: cam.x - k[0] * 80, y: cam.y - k[1] * 80, s: cam.s }, 150);
    });
    view.addEventListener('focusin', (e) => {
      const t = e.target.closest('.pt');
      if (t && e.target.matches(':focus-visible')) {
        s.touch();
        show(t, 300);
      }
    });
    view.addEventListener(
      'wheel',
      (e) => {
        if (e.ctrlKey || e.metaKey) {
          e.preventDefault();
          s.touch();
          const r = view.getBoundingClientRect();
          zoom(Math.exp(-e.deltaY * 0.01), e.clientX - r.left, e.clientY - r.top);
        }
      },
      { passive: false },
    );
    // Dragging. A mouse drags the board or a tile. On a phone, up and down stays with the page: a sideways swipe moves the board, two fingers move and zoom it, and holding a tile picks it up.
    const pts = new Map();
    let grab = null,
      hold = 0;
    const drop = () => {
      clearTimeout(hold);
      if (grab && grab.t) grab.t.classList.remove('lift');
      grab = null;
    };
    view.addEventListener('pointerdown', (e) => {
      if (e.button) return;
      s.touch();
      quiet = false;
      pts.set(e.pointerId, [e.clientX, e.clientY]);
      if (pts.size > 1) {
        drop();
        return;
      }
      const t = e.target.closest('.pa') ? null : e.target.closest('.pt'),
        mouse = e.pointerType === 'mouse';
      grab = { t: mouse ? t : null, moved: false, x: e.clientX, y: e.clientY };
      if (t && !mouse)
        hold = setTimeout(() => {
          if (grab && !grab.moved) {
            grab.t = t;
            grab.moved = true;
            t.classList.add('lift');
          }
        }, 320);
    });
    addEventListener('pointermove', (e) => {
      const p = pts.get(e.pointerId);
      if (!p) return;
      const dx = e.clientX - p[0],
        dy = e.clientY - p[1];
      if (pts.size === 2) {
        const o = [...pts].find(([i]) => i !== e.pointerId)[1],
          r = view.getBoundingClientRect(),
          d0 = Math.hypot(p[0] - o[0], p[1] - o[1]),
          d1 = Math.hypot(e.clientX - o[0], e.clientY - o[1]);
        pts.set(e.pointerId, [e.clientX, e.clientY]);
        look({ x: cam.x + dx / 2, y: cam.y + dy / 2, s: cam.s });
        if (d0 > 20) zoom(d1 / d0, (e.clientX + o[0]) / 2 - r.left, (e.clientY + o[1]) / 2 - r.top);
        quiet = true;
        return;
      }
      if (!grab) return;
      if (!grab.moved) {
        if (Math.hypot(e.clientX - grab.x, e.clientY - grab.y) < 6) return;
        if (!grab.t && e.pointerType !== 'mouse' && Math.abs(e.clientY - grab.y) >= Math.abs(e.clientX - grab.x)) {
          drop();
          quiet = true;
          return;
        }
        grab.moved = true;
        clearTimeout(hold);
        if (grab.t) grab.t.classList.add('lift');
      }
      pts.set(e.pointerId, [e.clientX, e.clientY]);
      quiet = true;
      if (grab.t) {
        const [x, y] = pos(grab.t);
        put(grab.t, x + dx / cam.s, y + dy / cam.s);
      } else look({ x: cam.x + dx, y: cam.y + dy, s: cam.s });
    });
    const up = (e) => {
      if (!pts.delete(e.pointerId)) return;
      if (e.type === 'pointercancel') quiet = false;
      if (grab && grab.t && grab.moved) quiet = e.type !== 'pointercancel';
      drop();
      if (quiet) setTimeout(() => (quiet = false), 60);
    };
    addEventListener('pointerup', up);
    addEventListener('pointercancel', up);
    view.addEventListener(
      'touchmove',
      (e) => {
        if ((e.touches.length > 1 || (grab && grab.t)) && e.cancelable) e.preventDefault();
      },
      { passive: false },
    );
    view.addEventListener('contextmenu', (e) => {
      if (pts.size) e.preventDefault();
    });
    view.addEventListener('dragstart', (e) => e.preventDefault());
  }

  /* the three sections below: each keeps its first state, plays itself, and hands over at the first touch */
  const section = (sel, setup) => {
    const el = $(sel),
      live = $$(':scope>:not(.cur):not(.again):not(.sr)', el),
      html = live.map((e) => e.innerHTML);
    const restore = () => {
      s.q = [];
      live.forEach((e, i) => (e.innerHTML = html[i]));
      if (setup.fresh) setup.fresh(s);
    };
    const s = scene(el, () => setup.play(s));
    s.restore = () => {
      restore();
      s.loop();
    };
    s.onTouch = () => {
      if (setup.taken) setup.taken(s);
    };
    el.addEventListener('pointerdown', () => s.touch());
    el.addEventListener('focusin', () => s.touch());
    el.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'mouse' && e.isTrusted) s.touch();
    });
    el.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.matches('.again')) {
        restore();
        s.say('Started over');
        return;
      }
      if (setup.press) setup.press(s, b);
    });
    if (setup.bind) setup.bind(s, el);
    if (setup.fresh) setup.fresh(s);
    if (s.auto) s.loop();
    else el.classList.add('touched');
    return s;
  };

  const DONE = { prices: ['Running the tests', 'Done. Every price is up to date'], payouts: ['On it', 'Done. Payouts have moved'] };
  const reply = (s, b) => {
    const li = b.closest('li'),
      id = li.dataset.ask,
      t = $(`.pt[data-id="${id}"]`, s.el),
      a = b.dataset.ans,
      no = a === 'Deny';
    const n = settle(li, $('.pop', s.el));
    pill($('.pill', s.el), n);
    if (no) set(t, 'thinking', 'Fine, I’ll check it another way');
    else
      set(
        t,
        'working',
        id === 'payouts' ? (a === 'In one go' ? 'All in one go, then' : 'One table at a time') : DONE[id][0],
        id === 'prices' ? 'testing' : 'writing',
        3200,
      );
    s.say(`${$('.pn', t).textContent}: ${a}. ${n ? n + ' left' : 'Nothing needs you'}`);
    s.later(3200, () => set(t, 'done', no ? 'Done. Checked by reading, not run' : DONE[id][1]));
  };
  section('.needs', {
    press(s, b) {
      if (b.matches('.pill')) {
        const p = $('.pop', s.el);
        p.style.visibility = p.style.visibility ? '' : 'hidden';
        b.setAttribute('aria-expanded', !p.style.visibility);
      } else if (b.dataset.ans) {
        const had = s.el.contains(document.activeElement);
        reply(s, b);
        if (had) $('.pill', s.el).focus({ preventScroll: true });
      }
    },
    play(s) {
      s.self(1800, () =>
        point(s, $('[data-ans=Allow]', s.el), () => {
          reply(s, $('[data-ans=Allow]', s.el));
          s.self(1300, () =>
            point(s, $('[data-ans="Table by table"]', s.el), () => {
              reply(s, $('[data-ans="Table by table"]', s.el));
              s.self(700, () => hide(s));
              s.self(6500, () => s.restore());
            }),
          );
        }),
      );
    },
  });

  const jobs = (s) => $$('.qc li:not(.out)', s.el),
    qfoot = (s) => {
      const all = jobs(s),
        wait = all.filter((l) => l.dataset.s !== 'taken'),
        tk = all.length - wait.length;
      wait.forEach((l, i) => {
        l.dataset.s = i ? 'queued' : 'next';
        $('i', l).textContent = l.dataset.s;
      });
      $('.qn', s.el).textContent =
        [wait.length && `${wait.length} queued`, tk && `${tk} taken`, s.did && `${s.did} done`].filter(Boolean).join(' · ') || 'Empty';
      $('.qf', s.el).textContent = all.length ? 'Agents take them in order' : 'All done. Add another?';
    };
  const work = (s, t, l, ms) => {
    const n = $('span', l).textContent;
    l.dataset.s = 'taken';
    $('i', l).textContent = 'taken';
    $('em', l).textContent = $('.pn', t).textContent;
    set(t, 'working', n, ['writing', 'running', 'testing'][s.did % 3], ms);
    if (kind(t) === 'block') $('use', t).setAttribute('href', '#block-' + (s.did % 2 ? 'testing' : 'writing'));
    qfoot(s);
    s.later(ms, () => {
      s.did++;
      l.classList.add('out');
      setTimeout(() => l.remove(), 320);
      set(t, 'done', 'Done: ' + n);
      qfoot(s);
      s.say(`${n}: done`);
      s.later(900, () => take(s, t));
    });
  };
  const take = (s, t) => {
    if (t.dataset.s === 'working') return;
    const l = jobs(s).find((l) => l.dataset.s !== 'taken');
    if (l) work(s, t, l, 3600);
    else set(t, 'idle', 'Waiting for a job');
  };
  const add = (s, n) => {
    if (jobs(s).length >= 6) return false;
    const l = mk('li', 'in');
    l.dataset.s = 'queued';
    l.append(mk('i', '', 'queued'), mk('span', '', n), mk('em'));
    $('.qc ol', s.el).append(l);
    qfoot(s);
    s.later(600, () =>
      $$('.pt', s.el).forEach((t) => {
        if (t.dataset.s === 'idle') take(s, t);
      }),
    );
    return true;
  };
  section('.qs', {
    fresh(s) {
      s.did = 0;
      const [a, b] = $$('.pt', s.el);
      if (calm.matches && !s.go) return;
      work(s, a, jobs(s)[0], 3400);
      s.later(1500, () => take(s, b));
    },
    bind(s, el) {
      el.addEventListener('submit', (e) => {
        e.preventDefault();
        const i = $('input', el),
          v = i.value.trim();
        if (!v) return;
        if (add(s, v)) {
          i.value = '';
          s.say(`${v}: added to the queue`);
        } else $('.qf', el).textContent = 'That’s plenty for now. Let them catch up.';
        if (!s.go && calm.matches) {
          s.go = 1;
          const t = $('.pt', el);
          work(s, t, jobs(s)[0], 3400);
        }
      });
    },
    taken(s) {
      const i = $('input', s.el);
      if (s.typing) {
        i.value = '';
        s.typing = false;
      }
    },
    play(s) {
      s.self(1600, () => {
        const i = $('input', s.el),
          txt = 'Post the notes';
        point(s, i, () => {
          s.typing = true;
          [...txt].forEach((c, k) =>
            s.self(100 * (k + 1), () => {
              i.value = txt.slice(0, k + 1);
            }),
          );
          s.self(100 * txt.length + 500, () => {
            s.typing = false;
            i.value = '';
            add(s, txt);
            hide(s);
          });
        });
      });
      s.self(19500, () => s.restore());
    },
  });

  const decide = (s, li, keep) => {
    if (li.dataset.r) return;
    li.dataset.r = keep ? 'k' : 'd';
    $('.fb', li).replaceChildren(mk('b', '', keep ? 'Kept' : 'Dropped'));
    $(`[data-sg="${li.dataset.fix}"]`, s.el).classList.add(keep ? 'keep' : 'drop');
    const all = $$('.nt li', s.el),
      left = all.filter((l) => !l.dataset.r).length,
      kept = all.filter((l) => l.dataset.r === 'k').length;
    if (left) return;
    $('.nl', s.el).textContent = kept ? 'Nice. I’ve tidied it up too.' : 'Fair enough. It’s all yours.';
    $('.nf', s.el).style.visibility = 'hidden';
    if (kept) $('.dg', s.el).classList.add('neat');
    s.say(`${kept} kept, ${3 - kept} dropped`);
  };
  const all = (s, k) => $$('.nt li', s.el).forEach((l, i) => s.later(1 + i * 250, () => decide(s, l, k)));
  section('.ds', {
    fresh(s) {
      $('.dg', s.el).classList.remove('neat');
      if (!s.auto) $$('.wait', s.el).forEach((e) => e.classList.remove('wait'));
    },
    taken(s) {
      $$('.wait', s.el).forEach((e) => e.classList.remove('wait'));
    },
    press(s, b) {
      const li = b.closest('li');
      if (li) {
        const had = document.activeElement === b;
        decide(s, li, !!b.dataset.keep);
        const n = $('.fb button', s.el) || $('.again', s.el);
        if (had) n.focus({ preventScroll: true });
      } else if ('all' in b.dataset) {
        all(s, !!b.dataset.all);
        $('.again', s.el).focus({ preventScroll: true });
      }
    },
    play(s) {
      const w = [...$$('.sg', s.el), $('.nt', s.el)];
      w.forEach((e) => e.classList.add('wait'));
      w.forEach((e, i) => s.self(1400 + i * 700, () => e.classList.remove('wait')));
      s.self(6200, () =>
        point(s, $('.fb button', s.el), () => {
          decide(s, $('.nt li', s.el), true);
          s.self(900, () =>
            point(s, $('[data-all="1"]', s.el), () => {
              all(s, true);
              s.self(700, () => hide(s));
              s.self(6000, () => s.restore());
            }),
          );
        }),
      );
    },
  });
  $$('.copy').forEach((b) =>
    b.addEventListener('click', () => {
      navigator.clipboard.writeText(b.previousElementSibling.textContent).then(
        () => (b.textContent = 'Copied'),
        () => (b.textContent = 'Select it and copy'),
      );
      setTimeout(() => (b.textContent = 'Copy'), 2000);
    }),
  );
}
