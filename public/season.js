// season.js: the seasonal look's drawings. Snow, a village and a few small characters in pixel
// art, behind the page; and now and then, for a moment, something in front of it. The staff
// pages (js/31-season.js) and the visitor kiosk (kiosk/kiosk.js) both use this; season.js on
// the server keeps what an administrator chose. Nothing here is loaded from anywhere: every
// picture is drawn from the letters below, one letter a pixel.
//
// What it keeps to: it draws behind everything and never takes a click meant for the page;
// snow stays off words that sit on the sky; it stops while a window (a dialog) is open or the
// tab is hidden; and with "reduce motion" on, or movement turned off, it is a still picture.

const Season = (() => {
  /**
   * Whether the look shows on a day: settings are { when: "off" | "dates" | "on", from, to },
   * the days as "MM-DD", both included, and a season may run over the new year.
   */
  function inSeason(settings, date = new Date()) {
    if (!settings || !["dates", "on"].includes(settings.when)) return false;
    if (settings.when === "on") return true;
    const day = `${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
    return settings.from <= settings.to ? day >= settings.from && day <= settings.to : day >= settings.from || day <= settings.to;
  }

  const rnd = (a, b) => a + Math.random() * (b - a);
  const pick = (list) => list[Math.floor(Math.random() * list.length)];

  // --- the drawings ------------------------------------------------------------------------------

  const PAL = {
    r: "#d8323f", R: "#9b1d35", p: "#f2767c", w: "#ffffff", s: "#cfe0f4", S: "#9db9dd", g: "#36a558", G: "#1d6f45", l: "#7fd672",
    b: "#9a6238", B: "#643d24", t: "#cf9455", T: "#a86d38", f: "#ffd2a6", F: "#eda77a", y: "#ffd54a", o: "#f5923a", O: "#c9691f",
    n: "#2c2440", c: "#7fd6f2", u: "#3f7fe0", e: "#a3a9bf"
  };
  const INK = "#2a2040";
  const BULBS = ["#ff4f5e", "#ffd54a", "#4fd67a", "#5aa9ff", "#ff8fd0"];
  const DIM = ["#8d2a3c", "#8f7730", "#2b6e48", "#33578f", "#8a4f78"];

  // Each character: its body, then its legs a step at a time, facing right; how fast it walks
  // (pixels a second; 0 stays put); and what it says when clicked.
  const ART = {
    santa: { name: "Santa", speed: 7, say: ["HO HO HO!", "HO HO!"], body: [
      "......rrrrr.....", "....rrrrrrrrr...", "...rrrrrrrrrrr..", "..rRRrrrrrrrrr..", ".rRRwwwwwwwwwww.", "wws.wwwwwwwwwww.", "wws..ffffffffff.", ".....ffffnffnff.",
      "....wpffffFFFfw.", "....wwwwwwwwwww.", "....wwwwwnnwwww.", "....wwwwwwwwwws.", "...rrwwwwwwwwsr.", "..rrrrwwwwwwsrrr", "..rRrrrwwwwsrrRr", "..wwrrrrrrrrrrww", "..ffnnnnyynnnnff", "...rrrrrrrrrrrR.", "...wwwwwwwwwwws."],
      legs: [["....RRR..RRR....", "....nnn..nnn....", "....nnnn.nnnn..."], ["...RRR....RRR...", "..nnnn....nnnn.."], ["....RRR..RRR....", "....nnn..nnn....", "....nnnn.nnnn..."], [".....RRRRR......", ".....nnnnn......", ".....nnnnnn....."]] },
    elf: { name: "Elf", speed: 13, say: ["GIFT FOR YOU!", "HI THERE!", "WRAP WRAP!"], body: [
      "..yy.........", "..ygg........", "...ggg.......", "..ggggg......", "..ggggggg....", ".GGggggggg...", "..rrrrrrrrr..", "..bbfffffff..", "ffFffnffnff..", ".Fffffffffff.", "...pffffFf...", "...rwrwrwr...", "..gggggggg...", ".gGggggggGg..", ".fGggggggff..", "..nnnnyynn...", "..gggggggG..."],
      legs: [["...rr..rr....", "...ww..ww....", "...GGG.GGG..."], ["..rr....rr...", "..GGG...GGG.."], ["...rr..rr....", "...ww..ww....", "...GGG.GGG..."], ["....rrrr.....", "....wwww.....", "....GGGGG...."]] },
    deer: { name: "Reindeer", speed: 6, say: ["SNUFF!", "CARROT?"], body: [
      "............t...t.t...t.", "............tt..t.t..tt.", ".............tt.t.t.tt..", "..............ttt.ttt...", "...............tt.tt....", "............TbbbbbbbbT..", ".............bbbbbbb.....", "..............bbnbbbb....", "..............bbbbbbbbF..", "..............bbbbbFFFnn.", "..............bbbbFFFFnn.", "..............BbbbbFFF..",
      ".............rrrrrr.....", ".w...........RrryrR.....", "wwtbbbbbbbbbbbbbbbb.....", "wbbbbrrrrrrbbbbbbbb.....", ".bbbbryryyrbbbbbbbw.....", ".bbbbrrrrrrbbbbbbww.....", "..bbbRRRRRRbbbbbbw......", "..bTTT.....TTTTbb......."],
      legs: [["..bb.TT.....TT.bb.......", "..bb.TT.....TT.bb.......", "..bb.TT.....TT.bb.......", "..bb.TT.....TT.bb.......", "..nn.nn.....nn.nn......."], [".bb...TT...TT...bb......", ".bb...TT...TT...bb......", "bb....TT...TT....bb.....", "nn.....nn.nn.....nn....."], ["..bb.TT.....TT.bb.......", "..bb.TT.....TT.bb.......", "..bb.TT.....TT.bb.......", "..bb.TT.....TT.bb.......", "..nn.nn.....nn.nn......."], ["...bbTT......TTbb.......", "...bbTT......TTbb.......", "...bTT........TTb.......", "...bTT........TTb.......", "...nnn........nnn......."]] },
    snowman: { name: "Snowman", speed: 0, say: ["BRRR!", "STAY COOL!"], body: [
      "......nnnnnnn......", "......nnnnnnn......", "......rrrrrrr......", "....nnnnnnnnnnn....", "......wwwwwww......", ".....wwnwwnwws.....", ".....wwwwooooo.....", ".....wwwwwwwss.....", "......nwwwnss......", ".....wwnnnwss......", ".....ggggggggg.....", "B....wwwwggwsss...B", ".BBwwwwwnggwwssBBB.", "..B.wwwwwggwwsss...", "....wwwwnwwwwsss...", "...wwwwwwwwwwwsss..", "..wwwwwwnwwwwwssss.", "..wwwwwwwwwwwwssss.", "..wwwwwwnwwwwsssss.", "...wwwwwwwwwsssss..", "....wsssssssssss..."], legs: [[]] },
    ginger: { name: "Gingerbread", speed: 19, say: ["CATCH ME!", "CRUMBS!"], body: [
      "....ttttt....", "...ttttttT...", "...ttnttnT...", "...tptttpT...", "...ttwwwtT...", "....ttttT....", ".wttttttttTw.", ".wtttrtttTTw.", "....tttttT...", "....ttrttT...", "...tttttttT.."],
      legs: [["...ttt.ttT...", "...www.www...", "...ttt.ttT..."], ["..ttt...ttT..", "..www...www.."], ["...ttt.ttT...", "...www.www...", "...ttt.ttT..."], [".....tttT....", ".....wwww....", ".....tttT...."]] },
    penguin: { name: "Penguin", speed: 11, say: ["WADDLE!", "WHEEE!"], body: [
      "..r.........", ".wwrrrrr....", "...rrrrrr...", "...wwwwww...", "...nnnnnn...", "..nnwnwwn...", "..nnwwnwoo..", "..nnwwwwooo.", "..cccccccc..", ".nncwwwwwn..", ".nnnwwwwwnn.", "nnnwwwwwwn.n", "n.nwwwwwwn..", "..nwwwwwwn..", "...nwwwwn..."],
      legs: [["...ooo.ooo.."], ["..ooo..oo..."], ["...ooo.ooo.."], ["...oo..ooo.."]] },
    cat: { name: "Office cat", speed: 0, say: ["PURR", "MEOW!"], body: [
      "....rrr.............", "..wrrrrr............", "..wwwwwww.ooooo.....", "..oo..ooooooooooo...", "..ooooooooOooOooo...", "..onnonnooOooOoooo..", ".woowpwoooooooooooo.", "..wwwwwoooooooooo.oo", "...wwwwoowwooowwooo."], legs: [[]] },
  };
  // Capital letters three pixels wide, for what they say.
  const F = { A:"010101111101101",B:"110101110101110",C:"011100100100011",D:"110101101101110",E:"111100110100111",F:"111100110100100",G:"011100101101011",H:"101101111101101",I:"111010010010111",J:"001001001101010",K:"101101110101101",L:"100100100100111",M:"101111111101101",N:"110101101101101",O:"111101101101111",P:"110101110100100",R:"110101110101101",S:"011100010001110",T:"111010010010010",U:"101101101101111",V:"101101101101010",W:"101101111111101",Y:"101101010010010",Z:"111001010100111","!":"010010010000010","?":"110001010000010" };

  function canvas(w, h) {
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    return c;
  }
  function box(g, color, x, y, w, h) {
    g.fillStyle = color;
    g.fillRect(Math.round(x), Math.round(y), w, h);
  }

  /** Rows of letters as a picture, with a dark line around its shape. */
  function sprite(rows) {
    const w = Math.max(...rows.map((r) => r.length)) + 2;
    const h = rows.length + 2;
    const c = canvas(w, h);
    const g = c.getContext("2d");
    const at = (x, y) => PAL[(rows[y] || "")[x]] || null;
    g.fillStyle = INK;
    for (let y = -1; y <= rows.length; y += 1) {
      for (let x = -1; x < w - 1; x += 1) if (!at(x, y) && (at(x - 1, y) || at(x + 1, y) || at(x, y - 1) || at(x, y + 1))) g.fillRect(x + 1, y + 1, 1, 1);
    }
    for (let y = 0; y < rows.length; y += 1) for (let x = 0; x < w; x += 1) if (at(x, y)) box(g, at(x, y), x + 1, y + 1, 1, 1);
    return c;
  }
  function flip(c) {
    const d = canvas(c.width, c.height);
    const g = d.getContext("2d");
    g.translate(c.width, 0);
    g.scale(-1, 1);
    g.drawImage(c, 0, 0);
    return d;
  }

  /** A tree h pixels high, and where its lights hang. */
  function makeTree(h, tiers) {
    const w = Math.round(h * 0.78) | 1;
    const c = canvas(w, h);
    const g = c.getContext("2d");
    const m = w >> 1;
    const bulbs = [];
    const top = 5;
    const tier = (h - top - 6) / tiers;
    box(g, "#643d24", m - 2, h - 7, 5, 7);
    box(g, "#8a5a34", m - 1, h - 7, 2, 7);
    for (let t = tiers - 1; t >= 0; t -= 1) {
      const y0 = Math.round(top + t * tier - (t ? 3 : 0));
      const y1 = Math.round(top + (t + 1) * tier);
      const from = t * 1.7 + 1;
      const to = ((m - 1) * (t + 1.15)) / (tiers + 0.15);
      for (let y = y0; y < y1; y += 1) {
        const half = Math.round(from + ((to - from) * (y - y0)) / (y1 - y0));
        for (let x = -half; x <= half; x += 1) {
          const q = x / (half + 1) + ((x * 7 + y * 5) % 5 - 2) * 0.07;
          box(g, q < -0.35 ? "#3fae5f" : q < 0.25 ? "#2a8a4d" : "#1c6641", m + x, y, 1, 1);
        }
      }
      const half = Math.round(to);
      for (let x = -half; x <= half; x += 1) {
        const d = Math.abs((x + 40) % 4 - 2);
        if (d < 2) box(g, "#165237", m + x, y1, 1, d ? 1 : 2);
        if (Math.abs(x) > half * 0.45 && (x + y1) % 3) box(g, x < 0 ? "#fff" : "#cfe0f4", m + x, y1 - 1 - (Math.abs(x) < half * 0.8 ? 1 : 0), 1, 1);
      }
      for (let i = 0, n = 2 + t; i < n; i += 1) {
        const k = i / (n - 1);
        bulbs.push([Math.round(m + (k - 0.5) * to * 1.25), Math.round(y1 - 4 + (i % 2) * 2 + Math.sin(k * Math.PI) * 2), (i + t * 2) % 5]);
      }
    }
    return { c, bulbs, m, w, h };
  }

  function makeCabin() {
    const c = canvas(52, 44);
    const g = c.getContext("2d");
    const b = (...a) => box(g, ...a);
    // chimney, walls, roof and its snow
    b("#7c3b3b", 35, 3, 6, 12); b("#9a5050", 35, 3, 2, 12); b("#5c2a30", 35, 7, 6, 1); b("#fff", 34, 1, 8, 3);
    for (let y = 21; y < 43; y += 1) b((y - 21) % 4 === 3 ? "#5f3a22" : (y - 21) % 4 === 0 ? "#b07a48" : "#96623a", 6, y, 40, 1);
    b("#5f3a22", 6, 21, 1, 22); b("#5f3a22", 45, 21, 1, 22);
    for (let i = 0; i < 17; i += 1) b(i < 10 ? "#fff" : i < 12 ? "#cfe0f4" : "#8f3242", 13 - i * 0.72, 6 + i, Math.round(26 + i * 1.44), 1);
    for (let x = 4; x < 48; x += 1) b(x % 11 > 7 ? "#cfe0f4" : "#fff", x, 15, 1, [3, 4, 4, 3, 2, 3, 5, 4, 3, 2, 2][x % 11]);
    // door and wreath
    b(INK, 21, 27, 10, 16); b("#2d7a4e", 22, 28, 8, 15); b("#1d5a3a", 22, 28, 1, 15); b("#ffd54a", 28, 36, 1, 2); b("#7fd672", 24, 30, 4, 4); b("#2d7a4e", 25, 31, 2, 2); b("#d8323f", 25, 33, 2, 2);
    for (const x of [9, 34]) {
      b(INK, x, 26, 9, 9); b("#ffe27a", x + 1, 27, 7, 7); b("#fff3b8", x + 1, 27, 3, 3); b(INK, x + 4, 27, 1, 7); b(INK, x + 1, 30, 7, 1); b("#fff", x - 1, 35, 11, 2);
    }
    return c;
  }

  let kit = null;
  /** Every picture, drawn the first time one is needed. */
  function art() {
    if (kit) return kit;
    const cast = {};
    for (const [id, a] of Object.entries(ART)) {
      const frames = a.legs.map((legs) => sprite(a.body.concat(legs)));
      cast[id] = { ...a, id, frames, back: frames.map(flip), w: frames[0].width, h: frames[0].height };
    }
    const arm = sprite(["ff.", "ff.", "ww.", "rr.", "rr.", ".r."]);
    kit = {
      cast,
      arm,
      armBack: flip(arm),
      gifts: [
        sprite(["..yy.yy..", "...yyy...", "rrrryrrrr", "rrrryrrrr", "RrrryrrrR", "rrrryrrrr", "rrrryrrrr", "RRRRyRRRR"]),
        sprite([".rr.rr.", "..rrr..", "gggrggg", "gggrggg", "gggrggg", "GGGrGGG"]),
        sprite(["..ww.ww..", "...www...", "uuuuwuuuu", "uuuuwuuuu", "uuuuwuuuu"])
      ],
      box: sprite(["rrrryrrrr", "RrrryrrrR", "rrrryrrrr", "rrrryrrrr", "RRRRyRRRR"]),
      lid: sprite(["..yy.yy..", "...yyy...", "rrrrryrrrrr", "RRRRRyRRRRR"]),
      sleigh: sprite(["........................", "R.......................", "rR......................", "rrR................rr...", "rrrrR.............rrrr..", "yrrrrrrrrrrrrrrrrrrrrr..", "yryryryryryryryryryryr..", ".rrrrrrrrrrrrrrrrrrrr...", ".RrrrrrrrrrrrrrrrrrR....", "...RRRRRRRRRRRRRRR......", "....y....y.....y........", "yyyyyyyyyyyyyyyyyyyyyy.y", ".....................yy."]),
      hat: sprite(["....rrrr....", "..rrrrrrrr..", ".rRrrrrrrrr.", ".Rrrrrrrrrr.", "ww.wwwwwwwww", "ww.wwwwwwwww"]),
      cabin: makeCabin(),
      tree: makeTree(58, 4),
      pines: [makeTree(34, 3).c, makeTree(26, 3).c]
    };
    return kit;
  }

  function words(g, text, x, y, color) {
    g.fillStyle = color;
    for (const ch of text) {
      const bits = F[ch];
      if (bits) for (let i = 0; i < 15; i += 1) if (bits[i] === "1") g.fillRect(x + (i % 3), y + Math.floor(i / 3), 1, 1);
      x += ch === " " ? 3 : 4;
    }
  }
  const wordsWidth = (text) => [...text].reduce((n, ch) => n + (ch === " " ? 3 : 4), -1);

  /** What a character says, in a bubble kept inside a picture W wide. */
  function bubble(g, text, cx, y, W) {
    const w = wordsWidth(text) + 6;
    const x = Math.max(1, Math.min(W - w - 1, Math.round(cx - w / 2)));
    const top = Math.max(1, Math.round(y));
    box(g, INK, x + 1, top - 1, w - 2, 13);
    box(g, INK, x, top, w, 11);
    box(g, "#fff", x + 1, top, w - 2, 11);
    const tail = Math.round(Math.max(x + 3, Math.min(x + w - 5, cx)));
    box(g, INK, tail - 1, top + 11, 4, 2);
    box(g, "#fff", tail, top + 11, 2, 1);
    words(g, text, x + 3, top + 3, INK);
  }

  // --- a character ---------------------------------------------------------------------------------

  /**
   * One of the cast, at x, walking between min and max. Options: dir (1 right, -1 left), gift (a
   * picture it carries), stay (never walks), wave, slide (moves without stepping), by (how far
   * below the others it stands).
   */
  class Actor {
    constructor(kind, x, min = 0, max = 0, options = {}) {
      Object.assign(this, { kind, a: art().cast[kind], x, min, max, dir: Math.random() < 0.5 ? -1 : 1, t: rnd(0, 9), idle: 0, vy: 0, dy: 0, text: null, left: 0, by: 0 }, options);
    }

    /** Clicked: it hops, and says something. */
    poke(text) {
      this.text = text || pick(this.a.say);
      this.left = 1.9;
      this.idle = 1.9;
      this.vy = this.kind === "cat" ? 18 : 42;
    }

    hop() {
      if (this.kind !== "snowman") this.vy = rnd(34, 48);
    }

    step(dt) {
      if (this.left > 0) {
        this.left -= dt;
        if (this.left <= 0) this.text = null;
      }
      if (this.vy || this.dy) {
        this.dy += this.vy * dt;
        this.vy -= 150 * dt;
        if (this.dy <= 0) { this.dy = 0; this.vy = 0; }
      }
      this.t += dt;
      if (!this.a.speed || this.stay) return;
      if (this.idle > 0) { this.idle -= dt; return; }
      this.x += this.dir * this.a.speed * dt;
      if (this.x < this.min) { this.x = this.min; this.dir = 1; } else if (this.x > this.max) { this.x = this.max; this.dir = -1; }
      // Now and then it stops to look around.
      if (!this.slide && Math.random() < dt * 0.12) this.idle = rnd(1, 3);
    }

    /** Draws it standing on `base`; not moving, it stands still. */
    draw(g, base, moving) {
      const walking = moving && this.a.speed && this.idle <= 0 && !this.stay && !this.slide;
      const i = walking ? Math.floor((this.t * this.a.speed) / 2.2) % this.a.frames.length : 0;
      const c = (this.dir < 0 ? this.a.back : this.a.frames)[i];
      const x = Math.round(this.x);
      const floor = Math.round(base + this.by);
      const y = Math.round(floor - c.height + 1 - this.dy);
      this.box = [x, y, c.width, c.height];
      box(g, "rgba(30,40,90,.18)", x + 2, floor, c.width - 4, 1);
      if (this.kind === "santa" && (this.wave || this.text)) {
        const up = moving ? Math.floor(this.t * 5) % 2 : 0;
        g.drawImage(this.dir > 0 ? kit.arm : kit.armBack, this.dir > 0 ? x + 14 + up : x - 1 - up, y + 9 - up);
      }
      g.drawImage(c, x, y);
      if (this.gift) g.drawImage(this.gift, this.dir > 0 ? x + c.width - 5 : x - this.gift.width + 5, y + (this.text ? 6 : 11));
    }

    talk(g, W) {
      if (this.text && this.box) bubble(g, this.text, this.box[0] + this.box[2] / 2, this.box[1] - 15, W);
    }

    hit(x, y) {
      const b = this.box;
      return Boolean(b) && x >= b[0] - 1 && x <= b[0] + b[2] + 1 && y >= b[1] - 1 && y <= b[1] + b[3] + 1;
    }
  }

  // --- the scene -------------------------------------------------------------------------------------

  function mix(a, b, k) {
    const rgb = (s) => [1, 3, 5].map((i) => parseInt(s.slice(i, i + 2), 16));
    const to = rgb(b);
    return `#${rgb(a).map((v, i) => Math.round(v + (to[i] - v) * k).toString(16).padStart(2, "0")).join("")}`;
  }
  const hill = (x, s) => Math.sin(x / 47 + s) * 6 + Math.sin(x / 19 + s * 2.3) * 2.5;

  function candyCane(g, x, y) {
    for (let i = 0; i < 9; i += 1) box(g, i % 4 < 2 ? "#d8323f" : "#fff", x, y - i, 2, 1);
    box(g, "#fff", x + 1, y - 10, 3, 1);
    box(g, "#d8323f", x + 3, y - 9, 2, 2);
  }

  function lampPost(g, x, H, night) {
    if (night) {
      g.globalAlpha = 0.16;
      box(g, "#ffe27a", x - 9, H - 45, 21, 17);
      box(g, "#ffe27a", x - 6, H - 48, 15, 23);
      g.globalAlpha = 1;
    }
    box(g, INK, x, H - 33, 3, 23); box(g, "#4a4468", x, H - 33, 1, 23); box(g, INK, x - 2, H - 41, 7, 9);
    box(g, night ? "#ffe88a" : "#fff3c4", x - 1, H - 40, 5, 7); box(g, INK, x + 1, H - 40, 1, 7); box(g, "#fff", x - 3, H - 43, 9, 2);
    box(g, "#d8323f", x - 2, H - 30, 3, 3); box(g, "#d8323f", x + 2, H - 30, 3, 3); box(g, "#9b1d35", x, H - 29, 3, 2);
  }

  // The village stands this high (its tree, on the snow), in its own pixels.
  const VILLAGE = 72;

  /**
   * The scene behind a page. Options: kiosk (the kiosk's own arrangement, larger); open (a
   * selector for the page's empty parts, where a click may reach a character); words (a selector
   * for text that sits straight on the sky, which snow stays off).
   *
   * show({ snow, characters, moving, night, village }) puts it up or changes it; hide() takes it
   * away; gift() and sleigh() are the two things that come in front; hop() makes everyone jump;
   * each(fn) has fn(dt, t) called with every frame, for what a page draws itself; kick() draws
   * for a moment when everything else is still.
   */
  function createScene({ kiosk = false, open = "html, body, main", words: wordy = "h1, h2" } = {}) {
    const root = document.documentElement;
    const still = window.matchMedia ? matchMedia("(prefers-reduced-motion: reduce)") : { matches: false, addEventListener() {} };
    const back = canvas(1, 1);
    const front = canvas(1, 1);
    for (const c of [back, front]) {
      c.className = "no-print";
      c.setAttribute("aria-hidden", "true");
    }
    back.style.cssText = "position:fixed;left:0;top:0;z-index:-1;image-rendering:pixelated;display:block";
    // In front of everything, dialogs included, as a popover; only while something is on it.
    front.setAttribute("popover", "manual");
    front.style.cssText = "position:fixed;left:0;top:0;right:auto;bottom:auto;margin:0;padding:0;border:0;max-width:none;max-height:none;background:transparent;overflow:hidden;pointer-events:none;image-rendering:pixelated";
    const g = back.getContext("2d");
    const f = front.getContext("2d");
    const extras = [];

    let look = null;          // what show() was given
    let shape = "";           // the size and arrangement the characters were placed for
    let asked = "";           // the last show(), to leave the snow falling when it says the same
    let W = 0;
    let H = 0;
    let px = 3;               // page pixels to one of the picture's
    let picture = null;       // everything that doesn't move
    let at = null;            // where the things with lights stand
    let actors = [];
    let flakes = [];
    let stars = [];
    let clouds = [];
    let smoke = [];
    let avoid = [];           // the words snow stays off, in the picture's pixels
    let avoidAt = 0;
    let sleighX = null;
    let gifts = [];
    let bits = [];
    let raf = 0;
    let last = 0;
    let clock = 3;
    let until = 0;            // keeping still: draw until then, so a click still shows its words

    const moving = () => Boolean(look?.moving) && !still.matches;
    const busy = () => sleighX !== null || gifts.length > 0 || bits.length > 0;

    function paint() {
      const N = look.night;
      const c = canvas(W, H);
      const b = c.getContext("2d");
      // The sky, in bands that run into each other.
      const top = N ? "#0b1230" : "#b4d2ee";
      const low = N ? "#2c4380" : "#dfecf9";
      const bands = 9;
      const sky = H - 20;
      for (let i = 0; i < bands; i += 1) {
        const y = Math.floor((i * sky) / bands);
        const color = mix(top, low, i / (bands - 1));
        box(b, color, 0, y, W, Math.ceil(sky / bands) + 1);
        if (i) for (let x = 0; x < W; x += 1) { if (x % 2 === 0) box(b, color, x, y - 1, 1, 1); if (x % 4 === 1) box(b, color, x, y - 2, 1, 1); }
      }
      stars = [];
      clouds = [];
      if (N) {
        for (let i = 0; i < (W * H) / 900; i += 1) stars.push([Math.floor(rnd(0, W)), Math.floor(rnd(0, H * 0.75)), rnd(0, 6)]);
        const mx = Math.round(W * 0.86);
        const my = Math.round(Math.max(40, Math.min(62, H * 0.24)));
        for (let y = -9; y <= 9; y += 1) { const q = Math.floor(Math.sqrt(90 - y * y)); box(b, "#fdf3cf", mx - q, my + y, q * 2 + 1, 1); }
        for (const [x, y, w, h] of [[-4, -3, 3, 2], [2, 2, 4, 3], [-2, 5, 2, 1], [3, -5, 2, 2]]) box(b, "#e6d5a3", mx + x, my + y, w, h);
      } else {
        clouds = [0, 1, 2, 3].slice(0, W < 170 ? 2 : 4).map((i) => ({ x: ((i + 0.3) * W) / 4, y: 40 + ((i * 37) % Math.max(30, H * 0.35)), w: 22 + i * 5 }));
      }
      if (look.village) {
        const [far, near, pine] = N ? ["#22366d", "#3a5291", "#1a2b59"] : ["#c3d8ee", "#d8e7f6", "#a7c4e0"];
        for (let x = 0; x < W; x += 1) { const y = Math.round(H - 46 + hill(x, 1)); box(b, far, x, y, 1, H - y); }
        for (let x = 4; x < W; x += 9) {
          const y = Math.round(H - 44 + hill(x, 1));
          const h = 9 + ((x * 7) % 6);
          for (let i = 0; i < h; i += 1) { const q = Math.floor((i % 5) * 0.6 + i / 4); box(b, pine, x - q, y - h + i + 2, q * 2 + 1, 1); }
        }
        for (let x = 0; x < W; x += 1) { const y = Math.round(H - 30 + hill(x * 1.3, 4) * 0.6); box(b, near, x, y, 1, H - y); }
      }
      // The snow on the ground.
      const [g1, g2, g3] = N ? ["#c3d3f0", "#9db3df", "#7f97ca"] : ["#ffffff", "#dfebf8", "#c4d8ed"];
      for (let x = 0; x < W; x += 1) {
        const y = Math.round(H - 17 + hill(x, 8) * 0.25);
        box(b, g1, x, y, 1, 5);
        box(b, g2, x, y + 5, 1, H);
        if ((x * 13) % 7 < 2) box(b, g2, x, y + 3, 1, 2);
        if ((x * 11) % 5 < 2) box(b, g3, x, H - 4 + ((x * 3) % 3), 1, 1);
      }
      at = kiosk
        ? { cabin: W * 0.045, tree: W * 0.74, pond: W * 0.62, snowman: W * 0.3, lamps: [0.26] }
        : { cabin: W * 0.045, tree: W * 0.5 - kit.tree.w / 2, pond: W * 0.86, snowman: W * 0.69, lamps: [0.24, 0.63] };
      for (const k of ["cabin", "tree", "pond", "snowman"]) at[k] = Math.round(at[k]);
      at.lamps = at.lamps.map((k) => Math.round(W * k));
      if (look.village) {
        for (const [k, i, d] of [[0.2, 0, 6], [0.385, 1, 5], [0.43, 0, 7], [0.58, 1, 6], [0.955, 0, 7]]) b.drawImage(kit.pines[i], Math.round(W * k), H - 6 - d - kit.pines[i].height);
        for (let y = -3; y <= 3; y += 1) { const q = Math.round(27 * Math.sqrt(1 - (y * y) / 14)); box(b, y === -3 ? "#7fb2d8" : "#a8dbf3", at.pond - q, H - 7 + y, q * 2, 1); }
        box(b, "#e3f6ff", at.pond - 14, H - 8, 9, 1);
        box(b, "#e3f6ff", at.pond + 4, H - 6, 12, 1);
        b.drawImage(kit.cabin, at.cabin, H - 55);
        for (const x of at.lamps) lampPost(b, x, H, N);
        b.drawImage(kit.tree.c, at.tree, H - 11 - kit.tree.h);
        b.drawImage(kit.gifts[0], at.tree + 1, H - 18);
        b.drawImage(kit.gifts[1], at.tree + 11, H - 15);
        b.drawImage(kit.gifts[2], at.tree + 29, H - 15);
        for (let i = 0; i < 6; i += 1) { const x = at.cabin + 60 + i * 7; if (kiosk ? x < W * 0.45 : x < at.lamps[0] - 6) candyCane(b, x, H - 12); }
      }
      picture = c;
    }

    /** Who is out, and where; a narrow screen has room for fewer. */
    function cast() {
      const few = W < 170;
      const end = W - 20;
      const all = kiosk
        ? [new Actor("snowman", at.snowman, 0, 0, { dir: 1 }), new Actor("deer", W * 0.06 + 52, 4, W * 0.3, { by: 2 }), new Actor("santa", W * 0.46, 0, 0, { stay: true, wave: true, dir: 1, by: 2 }),
          new Actor("elf", W * 0.55, W * 0.5, W * 0.72, { gift: kit.gifts[0], by: 4 }), new Actor("penguin", W * 0.85, W * 0.8, W * 0.95, { by: 5 }), new Actor("ginger", W * 0.2, 4, end, { by: 6 })]
        : [new Actor("snowman", at.snowman, 0, 0, { dir: -1 }), new Actor("deer", W * 0.6, W * 0.55, W * 0.63, { by: 1 }), new Actor("santa", W * 0.3, W * 0.17, W * 0.44, { by: 2 }),
          new Actor("elf", W * 0.4, W * 0.12, W * 0.6, { gift: kit.gifts[1], by: 5 }), new Actor("ginger", W * 0.6, 4, end, { by: 6 }), new Actor("penguin", at.pond, at.pond - 24, at.pond + 11, { slide: true, by: 2 })];
      return few ? all.filter((a) => (kiosk ? ["santa", "ginger"] : ["santa", "elf", "ginger", "snowman"]).includes(a.kind)) : all;
    }

    function layout() {
      px = kiosk && innerHeight >= 760 && innerWidth >= 700 ? 4 : 3;
      W = Math.ceil(innerWidth / px);
      H = Math.ceil(innerHeight / px);
      for (const c of [back, front]) {
        c.width = W;
        c.height = H;
        c.style.width = `${W * px}px`;
        c.style.height = `${H * px}px`;
      }
      // Too short a window for both the page and a village: the sky and the snow alone.
      look.village = Boolean(look.characters && look.wantVillage && H >= 170);
      paint();
      const now = `${W}x${H} ${look.village}`;
      if (now !== shape) {
        shape = now;
        actors = look.village ? cast() : [];
        smoke = [];
      }
      const many = { light: (W * H) / 1100, heavy: (W * H) / 330 }[look.snow] || 0;
      flakes = Array.from({ length: Math.round(many) }, () => ({ x: rnd(0, W), y: rnd(0, H), big: Math.random() < 0.28, p: rnd(0, 7) }));
      avoidAt = 0;
      if (look.village) {
        root.dataset.seasonVillage = "";
        root.style.setProperty("--season-village", `${VILLAGE * px}px`);
      } else delete root.dataset.seasonVillage;
    }

    /** Where words sit straight on the sky, looked up twice a second. */
    function findWords(now) {
      if (now - avoidAt < 500) return;
      avoidAt = now;
      avoid = [...document.querySelectorAll(wordy)].map((el) => {
        const r = el.getBoundingClientRect();
        return r.width && r.bottom > 0 && r.top < innerHeight ? [r.left / px - 2, r.top / px - 1, r.right / px + 2, r.bottom / px + 1] : null;
      }).filter(Boolean);
    }
    const free = (x, y) => !avoid.some((b) => x > b[0] && x < b[2] && y > b[1] && y < b[3]);

    function drawBack(dt, t) {
      const N = look.night;
      g.drawImage(picture, 0, 0);
      for (const [x, y, p] of stars) {
        const k = Math.sin(t * 1.4 + p);
        if (k <= -0.5 || !free(x, y)) continue;
        box(g, k > 0.75 ? "#fff" : "#a9bde8", x, y, 1, 1);
        if (k > 0.95) { box(g, "#fff", x - 1, y, 3, 1); box(g, "#fff", x, y - 1, 1, 3); }
      }
      for (const c of clouds) {
        c.x += dt * 1.2;
        if (c.x > W + 5) c.x = -c.w - 5;
        box(g, "#f7fbff", c.x, c.y, c.w, 5); box(g, "#f7fbff", c.x + 4, c.y - 3, c.w - 11, 3); box(g, "#f7fbff", c.x + 8, c.y - 5, 8, 2);
      }
      if (look.village) {
        const blink = Math.floor(t * 1.6);
        if (Math.random() < dt * 2) smoke.push({ x: at.cabin + 37, y: H - 56, age: 0 });
        for (const p of smoke) {
          p.age += dt;
          g.globalAlpha = Math.max(0, 0.7 * (1 - p.age / 4));
          const z = 2 + Math.floor(p.age);
          box(g, N ? "#8fa2cf" : "#ffffff", p.x + Math.sin(p.age * 2) * 2 + p.age * 2, p.y - p.age * 6, z, z);
        }
        g.globalAlpha = 1;
        smoke = smoke.filter((p) => p.age < 4);
        // The lights on the tree and the cabin, and the star.
        const ty = H - 11 - kit.tree.h;
        kit.tree.bulbs.forEach(([x, y, c], i) => {
          const lit = (i + blink) % 3 !== 0;
          if (lit && N) { g.globalAlpha = 0.3; box(g, BULBS[c], at.tree + x - 1, ty + y - 1, 4, 4); g.globalAlpha = 1; }
          box(g, (lit ? BULBS : DIM)[c], at.tree + x, ty + y, 2, 2);
        });
        for (let i = 0; i < 9; i += 1) box(g, ((i + blink) % 2 ? BULBS : DIM)[i % 5], at.cabin + 6 + i * 5, H - 33, 2, 2);
        const sx = at.tree + kit.tree.m;
        const sy = ty + 2;
        box(g, "#ffd54a", sx - 3, sy, 7, 2); box(g, "#ffd54a", sx - 1, sy - 2, 3, 6); box(g, "#ffd54a", sx, sy - 4, 1, 2); box(g, "#fff6c9", sx, sy - 1, 1, 3);
        if (blink % 2) { box(g, "#fff6c9", sx - 5, sy - 3, 1, 1); box(g, "#fff6c9", sx + 5, sy - 3, 1, 1); }
        actors.sort((a, b) => a.by - b.by);
        for (const a of actors) { a.step(dt); a.draw(g, H - 9, moving()); }
        for (const a of actors) a.talk(g, W);
      }
      for (const s of flakes) {
        s.y += dt * (s.big ? 17 : 9);
        s.x += dt * (Math.sin(t * 0.8 + s.p) * 5 + 1.5);
        if (s.y > H) { s.y = -2; s.x = rnd(0, W); }
        if (s.x > W) s.x = 0;
        if (free(s.x, s.y)) box(g, s.big ? "#fff" : N ? "#b9c9ee" : "#f6faff", s.x, s.y, s.big ? 2 : 1, s.big ? 2 : 1);
      }
    }

    function drawFront(dt, t) {
      f.clearRect(0, 0, W, H);
      if (sleighX !== null) {
        sleighX += dt * Math.max(70, W / 6);
        const x = Math.round(sleighX);
        const y = (o) => Math.round(Math.min(60, H * 0.24) + Math.sin(t * 3 + o) * 2.5);
        if (Math.random() < dt * 26) bits.push({ x: x + rnd(0, 16), y: y(0) + 24, vx: -6, vy: rnd(2, 12), g: 0, life: rnd(0.6, 1.3), c: pick(["#ffd54a", "#fff3b8", "#ffffff"]), z: pick([1, 1, 2]) });
        const rider = kit.cast.santa.frames[0];
        f.drawImage(rider, 0, 0, rider.width, 19, x + 8, y(0) - 4, rider.width, 19);
        f.drawImage(kit.gifts[0], x + 1, y(0) + 5);
        f.drawImage(kit.sleigh, x, y(0) + 10);
        box(f, INK, x + 22, y(0) + 18, 78, 1);
        [34, 66].forEach((o, i) => f.drawImage(kit.cast.deer.frames[Math.floor(t * 8 + i) % 2 ? 1 : 3], x + o, y(1 + i) - 3));
        if (sleighX > W + 10) sleighX = null;
      }
      for (const b of gifts) {
        b.t += dt;
        const land = Math.min(1, b.t / 0.35);
        const x = Math.round(b.x);
        const y = Math.round(b.y - (1 - land * land) * 40);
        if (b.t > 0.6 && !b.open) {
          b.open = true;
          for (let i = 0; i < 46; i += 1) {
            const a = rnd(-Math.PI * 0.92, -Math.PI * 0.08);
            const v = rnd(25, 85);
            bits.push({ x: x + 6, y: y + 2, vx: Math.cos(a) * v, vy: Math.sin(a) * v, g: 95, life: rnd(0.9, 1.7), c: pick([...BULBS, "#fff"]), z: pick([1, 2, 2]) });
          }
        }
        const shake = b.t > 0.35 && !b.open ? Math.round(Math.sin(b.t * 60)) : 0;
        const up = b.open ? (b.t - 0.6) * 70 : 0;
        if (b.open) {
          const inside = kit.cast.ginger.frames[0];
          const out = Math.max(1, Math.min(13, Math.round((b.t - 0.6) * 45)));
          f.drawImage(inside, 0, 0, inside.width, out, x - 2, y + 3 - out, inside.width, out);
        }
        f.drawImage(kit.box, x + shake, y + 3);
        if (up < 26) f.drawImage(kit.lid, x - 1 + shake + Math.round(up / 3), y - 2 - Math.round(up));
      }
      gifts = gifts.filter((b) => b.t < 1.7);
      for (const p of bits) {
        p.life -= dt;
        p.vy += p.g * dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        box(f, p.c, p.x, p.y, p.z, p.z);
      }
      bits = bits.filter((p) => p.life > 0);
      if (!busy()) lower();
    }

    /** Puts the front picture over whatever is open now, or takes it away. */
    function raise() {
      if (typeof front.showPopover !== "function") { front.hidden = false; front.style.zIndex = 80; return; }
      if (front.matches(":popover-open")) front.hidePopover();
      front.showPopover();
    }
    function lower() {
      if (typeof front.hidePopover !== "function") front.hidden = true;
      else if (front.matches(":popover-open")) front.hidePopover();
    }

    function loop(now) {
      raf = 0;
      if (!look) return;
      if (!moving() && now >= until && last) return; // a still picture needs no more frames
      raf = requestAnimationFrame(loop);
      // Twenty frames a second is plenty for pixels, and light on an old desk computer.
      if (now - last < (busy() ? 28 : 46)) return;
      const dt = last ? Math.min(0.08, (now - last) / 1000) : 0;
      last = now || 1;
      if (moving()) clock += dt;
      // A window is open over the page: what is behind it waits.
      if (!document.querySelector("dialog[open]")) frame(moving() ? dt : 0, dt, now);
      if (busy()) drawFront(dt, clock);
    }

    function frame(dt, real, now) {
      findWords(now);
      if (!dt) for (const a of actors) { if (a.left > 0 && (a.left -= real) <= 0) a.text = null; a.vy = 0; a.dy = 0; }
      drawBack(dt, clock);
      for (const fn of extras) fn(dt, clock, real);
    }

    function kick() {
      if (!look) return;
      until = performance.now() + 2300;
      if (!raf) raf = requestAnimationFrame(loop);
    }

    function onClick(e) {
      if (!look?.village || !(e.target instanceof Element) || !e.target.matches(open)) return;
      const a = [...actors].reverse().find((q) => q.hit(e.clientX / px, e.clientY / px));
      if (!a) return;
      a.poke();
      kick();
    }
    let pointing = false;
    function onMove(e) {
      const over = Boolean(look?.village) && e.target instanceof Element && e.target.matches(open) && actors.some((q) => q.hit(e.clientX / px, e.clientY / px));
      if (over !== pointing) { pointing = over; document.body.style.cursor = over ? "pointer" : ""; }
    }
    let resizing;
    const onResize = () => { clearTimeout(resizing); resizing = setTimeout(() => { if (look) { layout(); kick(); } }, 120); };
    still.addEventListener("change", () => { if (look) { mark(); kick(); } });

    /** Says on <html> that nothing is to move, for what CSS moves. */
    function mark() {
      if (moving()) delete root.dataset.seasonStill;
      else root.dataset.seasonStill = "";
    }

    function show(next) {
      const same = JSON.stringify(next);
      if (look && same === asked) return;
      asked = same;
      art();
      const first = !look;
      look = { snow: next.snow, characters: next.characters !== false, moving: next.moving !== false, night: Boolean(next.night), wantVillage: next.village !== false, village: false };
      if (first) {
        document.body.prepend(back);
        document.body.append(front);
        document.addEventListener("click", onClick);
        document.addEventListener("pointermove", onMove, { passive: true });
        addEventListener("resize", onResize);
        last = 0;
      }
      mark();
      layout();
      kick();
    }

    function hide() {
      if (!look) return;
      look = null;
      cancelAnimationFrame(raf);
      raf = 0;
      shape = "";
      sleighX = null;
      gifts = [];
      bits = [];
      lower();
      back.remove();
      front.remove();
      document.body.style.cursor = "";
      document.removeEventListener("click", onClick);
      document.removeEventListener("pointermove", onMove);
      removeEventListener("resize", onResize);
      delete root.dataset.seasonVillage;
      delete root.dataset.seasonStill;
    }

    return {
      show,
      hide,
      kick,
      each: (fn) => extras.push(fn),
      get showing() { return Boolean(look); },
      get moving() { return Boolean(look) && moving(); },
      /** A present drops in, shakes and opens: at the middle of the page's foot, or beside Santa at the kiosk. */
      gift() {
        if (!look || !look.characters || !moving()) return false;
        gifts.push(kiosk && look.village ? { x: W * 0.41, y: H - 20, t: 0 } : { x: W / 2 - 6, y: H - 42, t: 0 });
        raise();
        kick();
        return true;
      },
      /** The sleigh goes by, once. */
      sleigh() {
        if (!look || !look.characters || !moving() || sleighX !== null) return false;
        sleighX = -118;
        raise();
        kick();
        return true;
      },
      hop(saying = null) {
        if (!look || !moving()) return;
        for (const a of actors) if (saying && a.kind === "santa") a.poke(saying); else a.hop();
      }
    };
  }

  // --- pieces a page hangs on itself ------------------------------------------------------------------

  /** Snow along the top of something `width` page pixels wide, on a canvas of its own; n varies it. */
  function snowCap(width, n, night) {
    const w = Math.max(1, Math.floor(width / 3));
    const c = canvas(w, 12);
    const g = c.getContext("2d");
    for (let x = 1; x < w - 1; x += 1) {
      const edge = Math.min(x, w - 1 - x);
      const lump = Math.sin(x / 6.5 + n * 2) + Math.sin(x / 15 + n);
      const top = Math.max(0, Math.round(1.6 - lump * 0.7)) + Math.max(0, 3 - Math.floor(edge / 1.5));
      const drip = Math.abs(Math.sin(x / 4.2 + n * 1.7)) * 2 + Math.max(0, Math.sin(x / 11 + n)) * 2;
      const foot = Math.min(12, Math.round(4.3 + drip + (edge < 3 ? 2 : 0)));
      if (foot <= top) continue;
      box(g, "#fff", x, top, 1, foot - top);
      box(g, night ? "#8ea6d6" : "#b5cde8", x, foot - 1, 1, 1);
      if (foot - top > 3) box(g, night ? "#c9d8f4" : "#dce9f7", x, foot - 2, 1, 1);
    }
    c.style.width = `${width}px`;
    c.style.height = "36px";
    return c;
  }

  /** A string of lights across a canvas, `width` page pixels wide; n is the step of their blinking. */
  function drawLights(c, width, n, night) {
    const W = Math.ceil(width / 2);
    if (c.width !== W || c.height !== 12) {
      c.width = W;
      c.height = 12;
      c.style.width = `${W * 2}px`;
      c.style.height = "24px";
    }
    const g = c.getContext("2d");
    g.clearRect(0, 0, W, 12);
    const sag = (x) => Math.round(Math.sin(((x % 48) / 48) * Math.PI) * 4);
    for (let x = 0; x < W; x += 1) box(g, night ? "#5f7a6b" : "#1d5a3a", x, sag(x), 1, 1);
    for (let x = 6, i = 0; x < W; x += 12, i += 1) {
      const y = sag(x) + 1;
      const lit = (i + n) % 3 !== 0;
      const color = (lit ? BULBS : DIM)[i % 5];
      if (lit) {
        g.globalAlpha = night ? 0.35 : 0.25;
        box(g, color, x - 2, y + 1, 6, 5);
        box(g, color, x - 1, y, 4, 7);
        g.globalAlpha = 1;
      }
      box(g, "#1d4a34", x, y, 2, 1); box(g, color, x - 1, y + 1, 4, 3); box(g, color, x, y + 4, 2, 1);
      if (lit) box(g, "#fff", x, y + 2, 1, 1);
    }
  }

  return { inSeason, art, Actor, createScene, snowCap, drawLights, words };
})();

// The tests read this file too (inSeason needs no page).
if (typeof module === "object" && module.exports) module.exports = Season;
