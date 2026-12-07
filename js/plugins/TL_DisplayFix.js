//=============================================================================
// TL_DisplayFix.js
//=============================================================================
/*:
 * @target MZ
 * @plugindesc Post-translation display fixes: log wrapping, message wrapping, label fitting, text-picture fitting.
 * @author lynxwall_
 * @orderAfter TranslationUpdateCheck
 *
 * @help TL_DisplayFix.js
 *
 * Load this plugin LAST. It only wraps existing functions; no data is changed.
 *
 * - LogMessage: a log line wider than its box continues on the next row(s),
 *   with the current colour kept and a hanging indent after the leading icon.
 * - Message window: normal font size is kept. A line that would leave the
 *   visible text area is broken between words (never shrunk); the native
 *   pagination is kept. Explicit line breaks are kept unless
 *   "MessageNewlineMode" says otherwise.
 * - Single-line labels (Bitmap.drawText with a width): at most 25 %
 *   horizontal compression, then a smaller font down to "MinFontScale".
 * - DTextPicture text pictures: a picture that would run into the next text
 *   picture on its right is compressed (25 % max), then drawn smaller.
 *
 * @param LogWrap
 * @text Wrap log lines
 * @type boolean
 * @default true
 *
 * @param LogRightMargin
 * @text Log right margin (px)
 * @type number
 * @default 6
 *
 * @param MessageWrap
 * @text Wrap message lines that overflow
 * @type boolean
 * @default true
 *
 * @param MessageNewlineMode
 * @text Explicit message line breaks
 * @type select
 * @option off
 * @option overflowOnly
 * @option sentence
 * @option all
 * @default off
 * @desc off: keep all. overflowOnly: rejoin after a line the fix had to break. sentence: rejoin unless after a sentence end. all: rejoin all.
 *
 * @param LabelFit
 * @text Fit single-line labels
 * @type boolean
 * @default true
 *
 * @param MaxCompression
 * @text Max horizontal compression (ratio)
 * @type number
 * @decimals 2
 * @default 0.75
 *
 * @param MinFontScale
 * @text Min font scale (ratio)
 * @type number
 * @decimals 2
 * @default 0.60
 *
 * @param DTextFit
 * @text Fit text pictures to their neighbours
 * @type boolean
 * @default true
 *
 * @param DTextGap
 * @text Gap between text pictures (px)
 * @type number
 * @default 6
 *
 * @param EllipsisAsDots
 * @text Draw "…" as "..."
 * @type boolean
 * @default false
 * @desc The main font draws U+2026 Japanese-style (centred, full width). Render only; data unchanged.
 *
 * @param SymbolFallbackFont
 * @text Font for symbols missing from the main font
 * @type string
 * @default
 * @desc Empty = unchanged (system fallback). Example: ラノベポップ
 *
 * @param Debug
 * @type boolean
 * @default false
 */
(() => {
    "use strict";
    const PLUGIN = "TL_DisplayFix";
    const raw = PluginManager.parameters(PLUGIN) || {};
    const bool = (v, d) => (v === undefined || v === "" ? d : String(v) === "true");
    const num = (v, d) => (v === undefined || v === "" || isNaN(Number(v)) ? d : Number(v));
    const P = {
        logWrap: bool(raw.LogWrap, true),
        logRightMargin: num(raw.LogRightMargin, 6),
        messageWrap: bool(raw.MessageWrap, true),
        newlineMode: ["off", "overflowOnly", "sentence", "all"].includes(raw.MessageNewlineMode) ? raw.MessageNewlineMode : "off",
        labelFit: bool(raw.LabelFit, true),
        maxCompression: Math.min(1, Math.max(0.5, num(raw.MaxCompression, 0.75))),
        minFontScale: Math.min(1, Math.max(0.3, num(raw.MinFontScale, 0.6))),
        dTextFit: bool(raw.DTextFit, true),
        dTextGap: num(raw.DTextGap, 6),
        ellipsisAsDots: bool(raw.EllipsisAsDots, false),
        symbolFont: String(raw.SymbolFallbackFont || ""),
        debug: bool(raw.Debug, false)
    };
    const TLF = (window.TL_DisplayFix = { params: P, stats: { logRows: 0, msgBreaks: 0, labelFits: 0, dTextFits: 0 } });
    const log = (...a) => { if (P.debug) console.log("[" + PLUGIN + "]", ...a); };

    //-------------------------------------------------------------------------
    // Measurement: private canvas, real (loaded) fonts, cache only once loaded
    //-------------------------------------------------------------------------
    const mCanvas = document.createElement("canvas");
    mCanvas.width = 8;
    mCanvas.height = 8;
    const mCtx = mCanvas.getContext("2d");
    const mCache = new Map();
    const fontsReady = () => typeof FontManager === "undefined" || FontManager.isReady();
    TLF.measure = function(text, face, size, bold, italic) {
        if (!text) return 0;
        const key = (italic ? "i" : "") + (bold ? "b" : "") + size + "|" + face;
        let m = mCache.get(key);
        if (!m) {
            m = new Map();
            mCache.set(key, m);
        }
        let w = m.get(text);
        if (w !== undefined) return w;
        mCtx.font = (italic ? "italic " : "") + (bold ? "bold " : "") + size + "px " + face;
        w = mCtx.measureText(text).width;
        if (fontsReady()) m.set(text, w);
        return w;
    };
    // Graphemes (no Intl.Segmenter on Chromium 85): code points + following combining marks / ZWJ sequences / VS.
    TLF.graphemes = function(s) {
        const out = [];
        for (const cp of Array.from(s)) {
            if (out.length && /^[\p{M}‍︀-️]$/u.test(cp)) out[out.length - 1] += cp;
            else if (out.length && /‍$/.test(out[out.length - 1])) out[out.length - 1] += cp;
            else out.push(cp);
        }
        return out;
    };
    // Width = max(sum of graphemes, whole string): the message window may draw character by character.
    TLF.runWidth = function(s, face, size) {
        const whole = TLF.measure(s, face, size);
        let sum = 0;
        for (const g of TLF.graphemes(s)) sum += TLF.measure(g, face, size);
        return Math.max(whole, sum);
    };

    //-------------------------------------------------------------------------
    // Render-time typography (data unchanged): "…" drawn as "..." when asked
    //-------------------------------------------------------------------------
    TLF.typo = s => (P.ellipsisAsDots && s.indexOf("…") >= 0 ? s.replace(/…/g, "...") : s);
    const _convertEscape = Window_Base.prototype.convertEscapeCharacters;
    Window_Base.prototype.convertEscapeCharacters = function(text) {
        return TLF.typo(_convertEscape.apply(this, arguments));
    };

    //-------------------------------------------------------------------------
    // Tokenizer for escape-coded text (accepts "\" or ESC as escape char)
    //-------------------------------------------------------------------------
    const CJK = /[぀-ヿ㐀-鿿＀-￯　-〿]/;
    const NO_LINE_START = /^[、。，．・：；？！ー～…‥」』）】〕〉》｝’”ぁぃぅぇぉっゃゅょゎァィゥェォッャュョヮヵヶ!?.,:;)\]}♡♪]/;
    const NO_LINE_END = /[「『（【〔〈《｛‘“(\[{]$/;
    TLF.tokenize = function(text) {
        const toks = [];
        let i = 0;
        let buf = "";
        const pushText = () => { if (buf) { toks.push({ t: "text", s: buf }); buf = ""; } };
        while (i < text.length) {
            const c = text[i];
            if (c === "\x1b" || c === "\\") {
                const rest = text.slice(i + 1);
                const m = /^([$.|^!><{}\\]|[A-Z]+)(\[[^\]]*\])?/i.exec(rest);
                if (m) {
                    pushText();
                    toks.push({ t: "code", s: text.substr(i, 1 + m[0].length), code: m[1].toUpperCase(), arg: m[2] ? m[2].slice(1, -1) : null });
                    i += 1 + m[0].length;
                    continue;
                }
            }
            if (c === "\n") {
                pushText();
                toks.push({ t: "nl", s: c });
                i++;
                continue;
            }
            buf += c;
            i++;
        }
        pushText();
        return toks;
    };
    // Split text tokens into words / spaces / CJK chars (break opportunities)
    TLF.pieces = function(toks) {
        const out = [];
        for (const tk of toks) {
            if (tk.t !== "text") { out.push(tk); continue; }
            const re = /( +)|([^ ]+)/g;
            let m;
            while ((m = re.exec(tk.s))) {
                if (m[1]) out.push({ t: "space", s: m[1] });
                else {
                    // split CJK runs into single characters (kinsoku applied at break time)
                    const w = m[2];
                    if (CJK.test(w)) {
                        let cur = "";
                        for (const g of TLF.graphemes(w)) {
                            if (CJK.test(g)) {
                                if (cur) { out.push({ t: "word", s: cur }); cur = ""; }
                                out.push({ t: "word", s: g, cjk: true });
                            } else cur += g;
                        }
                        if (cur) out.push({ t: "word", s: cur });
                    } else {
                        // break opportunities inside a word: after a hyphen between letters, after …/... before a letter
                        for (const part of w.split(/(?<=[A-Za-z]-)(?=[A-Za-z])|(?<=…|\.\.\.)(?=[A-Za-z])/)) {
                            if (part) out.push({ t: "word", s: part });
                        }
                    }
                }
            }
        }
        return out;
    };

    //-------------------------------------------------------------------------
    // Generic greedy wrapper on pieces. ctx: { face, size, iconAdvance(code), avail(row) , startX }
    // Returns array of rows (arrays of pieces) or null when the text must not be recomposed.
    //-------------------------------------------------------------------------
    TLF.wrapPieces = function(pcs, ctx) {
        let size = ctx.size;
        const rows = [[]];
        let x = ctx.firstX !== undefined ? ctx.firstX : (ctx.startX || 0);
        let row = 0;
        const width = p => {
            if (p.t === "code") {
                if (p.code === "I") return ctx.iconAdvance;
                return 0;
            }
            if (p.t === "space" || p.t === "word") return TLF.runWidth(p.s, ctx.face, size);
            return 0;
        };
        const applyCode = p => {
            if (p.code === "FS" && p.arg) size = Number(p.arg) || size;
            else if (p.code === "{") { if (size <= 96) size += 12; }
            else if (p.code === "}") { if (size >= 24) size -= 12; }
        };
        for (let k = 0; k < pcs.length; k++) {
            const p = pcs[k];
            if (p.t === "code" && (p.code === "PX" || p.code === "PY" || p.code === "LW")) return null;
            if (p.t === "nl") {
                rows[row].push(p);
                rows.push([]);
                row++;
                x = ctx.startX || 0;
                continue;
            }
            if (p.t === "code") {
                applyCode(p);
                const w = width(p);
                if (w && x + w > ctx.avail(row) && rows[row].some(q => q.t !== "code")) {
                    rows.push([]); row++; x = ctx.startX || 0;
                    rows[row].push({ t: "autonl" });
                }
                rows[row].push(p);
                x += w;
                continue;
            }
            const w = width(p);
            if (p.t === "space") {
                rows[row].push(p);
                x += w;
                continue;
            }
            // word
            const avail = ctx.avail(row);
            if (avail - (ctx.startX || 0) < 3 * TLF.measure("M", ctx.face, size)) return null; // area too small: no wrap
            if (x + w <= avail) {
                rows[row].push(p);
                x += w;
                continue;
            }
            // find a break point in the current row (last space, or after a hyphen / ellipsis / icon, or CJK)
            const cur = rows[row];
            let cut = -1;
            for (let j = cur.length - 1; j >= 0; j--) {
                const q = cur[j];
                if (q.t === "space") { cut = j; break; }
                if (q.t === "word" && j === cur.length - 1) {
                    if (/[A-Za-z]-$/.test(q.s) || /(…|\.\.\.)$/.test(q.s) && /^[A-Za-z]/.test(p.s)) { cut = j + 0.5; break; }
                    if (q.cjk && p.cjk && !NO_LINE_START.test(p.s) && !NO_LINE_END.test(q.s)) { cut = j + 0.5; break; }
                }
                if (q.t === "code" && q.code === "I" && j === cur.length - 1) { cut = j + 0.5; break; }
            }
            let hasContent = cur.some(q => q.t === "word");
            if (cut < 0) hasContent = false; // no break opportunity on this row: the word is cut between graphemes
            if (cut >= 0 && hasContent) {
                let moved;
                if (cut % 1 === 0) {
                    moved = cur.splice(cut); // remove the space, keep what follows
                    moved.shift();
                } else {
                    moved = cur.splice(Math.ceil(cut));
                }
                // trailing spaces stay on the previous row only if not at the cut
                rows.push([{ t: "autonl" }]);
                row++;
                x = ctx.startX || 0;
                for (const q of moved) {
                    rows[row].push(q);
                    x += width(q);
                }
                k--; // retry the current word on the new row
                continue;
            }
            if (!hasContent) {
                // word longer than the whole row: cut between graphemes
                let part = "";
                const gs = TLF.graphemes(p.s);
                let gi = 0;
                for (; gi < gs.length; gi++) {
                    const gw = TLF.runWidth(part + gs[gi], ctx.face, size);
                    if (x + gw > avail) break;
                    part += gs[gi];
                }
                if (!part && x <= (ctx.startX || 0)) { part = gs[0]; gi = 1; } // at least one grapheme per row
                if (gi >= gs.length) { rows[row].push(p); x += w; continue; }
                if (!part) { // nothing fits after what is already on the row: start a new row
                    rows.push([{ t: "autonl" }]);
                    row++;
                    x = ctx.startX || 0;
                    k--;
                    continue;
                }
                rows[row].push({ t: "word", s: part });
                rows.push([{ t: "autonl" }]);
                row++;
                x = ctx.startX || 0;
                pcs.splice(k + 1, 0, { t: "word", s: gs.slice(gi).join("") });
                continue;
            }
        }
        return rows;
    };

    //-------------------------------------------------------------------------
    // 1) LogMessage: continuation rows
    //-------------------------------------------------------------------------
    const logParams = PluginManager.parameters("LogMessage") || {};
    const LOG_FONT = num(logParams.fontSize, 20);
    const LOG_ICON = num(logParams.iconSize, 20);
    TLF.wrapLog = function(text, boxWidth) {
        const face = $gameSystem.mainFontFace();
        let conv = TLF.typo(String(text));
        text = conv;
        // measure with variables resolved like the plugin's drawTextEx will
        const toks = TLF.tokenize(conv);
        const resolved = [];
        for (const tk of toks) {
            if (tk.t === "code" && ["V", "N", "P", "G"].includes(tk.code)) {
                const n = Number(tk.arg);
                let s = "";
                if (tk.code === "V") s = String($gameVariables.value(n));
                else if (tk.code === "N") { const a = n >= 1 ? $gameActors.actor(n) : null; s = a ? a.name() : ""; }
                else if (tk.code === "P") { const a = n >= 1 ? $gameParty.members()[n - 1] : null; s = a ? a.name() : ""; }
                else s = TextManager.currencyUnit;
                resolved.push({ t: "text", s });
            } else resolved.push(tk);
        }
        const pcs = TLF.pieces(resolved);
        const avail = boxWidth - P.logRightMargin;
        // hanging indent = advance of the leading icon(s); continuation rows start there
        let indent = 0;
        for (const p of pcs) {
            if (p.t === "code" && p.code === "I") indent += LOG_ICON + 4;
            else if (p.t === "code") continue;
            else break;
        }
        if (indent > avail / 3) indent = 0;
        const wrapAt = a => TLF.wrapPieces(pcs.map(p => Object.assign({}, p)), { face, size: LOG_FONT, iconAdvance: LOG_ICON + 4, avail: () => a, firstX: 0, startX: indent });
        let rows = wrapAt(avail);
        if (!rows || rows.length <= 1) return [text];
        // widow control: the last row must not be one short word
        const rowPlain = r => r.filter(p => p.t === "word" || p.t === "space").map(p => p.s).join("").trim();
        const isWidow = rs => { const l = rowPlain(rs[rs.length - 1]); return !/ /.test(l) && l.length <= 8; };
        if (isWidow(rows)) {
            for (let shrink = 0.95; shrink >= 0.7; shrink -= 0.05) {
                const r2 = wrapAt(avail * shrink);
                if (!r2 || r2.length !== rows.length) break;
                if (!isWidow(r2)) { rows = r2; break; }
            }
        }
        // colour carried over to the continuation rows
        const out = [];
        let color = null;
        rows.forEach((r, ri) => {
            let s = ri > 0 ? (indent ? "\\PX[" + indent + "]" : "") + (color ? color : "") : "";
            for (const p of r) {
                if (p.t === "autonl") continue;
                if (p.t === "code" && p.code === "C") color = "\\C[" + p.arg + "]";
                s += p.t === "code" ? p.s.replace(/^\x1b/, "\\") : p.s;
            }
            out.push(ri > 0 ? s.replace(/^((?:\\[A-Z]+\[\d*\])*) +/i, "$1") : s);
        });
        // if the continuation indent itself makes a row too wide, re-wrap that row without indent (rare)
        return out;
    };
    const patchLog = lm => {
        const proto = lm && Object.getPrototypeOf(lm);
        if (!proto || proto._tlPatched || typeof proto.show !== "function") return;
        proto._tlPatched = true;
        const _show = proto.show;
        proto.show = function(text) {
            if (!P.logWrap) return _show.call(this, text);
            let rows;
            try {
                rows = TLF.wrapLog(text, this._width);
            } catch (e) {
                console.error(e);
                rows = [text];
            }
            if (rows.length > 1) TLF.stats.logRows += rows.length - 1;
            for (const r of rows) _show.call(this, r);
        };
    };
    const _callCommand = PluginManager.callCommand;
    PluginManager.callCommand = function(self, pluginName, commandName, args) {
        if (pluginName === "LogMessage" && SceneManager._scene && SceneManager._scene._logMessageWindow) {
            patchLog(SceneManager._scene._logMessageWindow);
        }
        return _callCommand.apply(this, arguments);
    };

    //-------------------------------------------------------------------------
    // 2) Message window: wrap at the visible width, keep native pagination
    //-------------------------------------------------------------------------
    const SENT_END = /([.!?♡♪…~～」』)"”*]|\.\.\.)\s*$/;
    const NAMEPLATE = /^　?\x1bC\[\d+\][^\n]*\x1bC\[0\]:\s*$/i;
    // Absolute right edge (contents coordinates) available to text on a given row of the page.
    Window_Message.prototype.tlAvailRight = function(row) {
        // visible client area (contents sprite may be offset/clipped), right margin = left margin, + outline
        const startX = this._textState ? this._textState.startX : 4;
        const offX = this._contentsSprite ? this._contentsSprite.x - this.padding : 0;
        const visibleW = Math.min(this.innerWidth - Math.max(0, offX), this.contents ? this.contents.width : this.innerWidth);
        let right = visibleW - startX - 2;
        // obstacles drawn on the window (MessageSkip icon) for the rows they cross
        const icon = this._icon;
        if (icon && icon.width > 0) {
            const lh = this.lineHeight();
            const ix = icon.x - icon.width * (icon.anchor ? icon.anchor.x : 0) - this.padding;
            const iy = icon.y - icon.height * (icon.anchor ? icon.anchor.y : 0) - this.padding;
            const top = row * lh, bottom = top + lh;
            if (iy < bottom && iy + icon.height > top) right = Math.min(right, ix - 4);
        }
        return right;
    };
    // Returns { text, auto } (auto = indices of the newlines added by the fix) or null when nothing changes.
    TLF.recomposeMessage = function(win, text) {
        const face = win.contents.fontFace;
        const size = win.contents.fontSize;
        const startX = win._textState.startX;
        const rowsPerPage = Math.max(1, Math.floor(Math.min(win.contents.height, win.innerHeight) / win.lineHeight()));
        const lines = text.split("\n");
        const mode = P.newlineMode;
        let body = lines;
        let head = [];
        if (lines.length > 1 && NAMEPLATE.test(lines[0])) {
            head = [lines[0]];
            body = lines.slice(1);
        }
        const plain = s => s.replace(/\x1b([A-Z]+(\[[^\]]*\])?|[$.|^!><{}\\])/gi, "");
        const join = (a, b) => a.replace(/ +$/, "") + " " + b.replace(/^ +/, "");
        const canJoin = (a, b) => plain(a).trim() !== "" && plain(b).trim() !== "" && !/^\x1b[<>]/.test(b);
        const wrapPara = (para, rowOffset, shrink) => {
            const pcs = TLF.pieces(TLF.tokenize(para));
            return TLF.wrapPieces(pcs, {
                face, size, startX, iconAdvance: ImageManager.standardIconWidth + 4,
                avail: r => startX + (win.tlAvailRight((rowOffset + r) % rowsPerPage) - startX) * shrink
            });
        };
        const render = rows => rows.map(r => r.filter(p => p.t !== "autonl" && p.t !== "nl").map(p => p.s).join("").replace(/ +$/, ""));
        // paragraphs -> array of rows per paragraph
        const doWrap = paras => {
            const out = [];
            let rowOffset = head.length;
            for (const para of paras) {
                const rows = P.messageWrap ? wrapPara(para, rowOffset, 1) : null;
                if (!rows) { out.push([para]); rowOffset++; continue; }
                let r = render(rows);
                // widow control: a paragraph broken by the fix must not end on one short word
                if (r.length > 1) {
                    const last = plain(r[r.length - 1]).trim();
                    if (!/ /.test(last) && last.length <= 8) {
                        for (let shrink = 0.95; shrink >= 0.7; shrink -= 0.05) {
                            const rows2 = wrapPara(para, rowOffset, shrink);
                            if (!rows2) break;
                            const r2 = render(rows2);
                            if (r2.length !== r.length) break;
                            const l2 = plain(r2[r2.length - 1]).trim();
                            if (/ /.test(l2) || l2.length > 8) { r = r2; break; }
                        }
                    }
                }
                rowOffset += r.length;
                out.push(r);
            }
            return out;
        };
        let paraRows;
        if (mode === "off" || body.length <= 1) {
            paraRows = doWrap(body);
        } else if (mode === "overflowOnly") {
            let paras = body.slice();
            paraRows = doWrap(paras);
            for (let pass = 0; pass < 8; pass++) {
                const idx = paraRows.findIndex((rows, i) => rows.length > 1 && i + 1 < paras.length && canJoin(paras[i], paras[i + 1]));
                if (idx < 0) break;
                paras.splice(idx, 2, join(paras[idx], paras[idx + 1]));
                paraRows = doWrap(paras);
            }
        } else {
            // sentence / all: rebuild paragraphs from the explicit lines
            const paras = [body[0]];
            for (let i = 1; i < body.length; i++) {
                const prev = paras[paras.length - 1];
                const keep = !canJoin(prev, body[i]) || (mode === "sentence" && SENT_END.test(plain(prev)));
                if (keep) paras.push(body[i]);
                else paras[paras.length - 1] = join(prev, body[i]);
            }
            paraRows = doWrap(paras);
        }
        let out = "";
        const auto = new Set();
        const parts = head.map(h => [h]).concat(paraRows);
        parts.forEach((rows, pi) => {
            if (pi > 0) out += "\n";
            rows.forEach((r, ri) => {
                if (ri > 0) { auto.add(out.length); out += "\n"; }
                out += r;
            });
        });
        if (out === text) return null;
        TLF.stats.msgBreaks += auto.size;
        return { text: out, auto };
    };
    const _startMessage = Window_Message.prototype.startMessage;
    Window_Message.prototype.startMessage = function() {
        _startMessage.apply(this, arguments);
        const ts = this._textState;
        if (!ts || ts.index !== 0 || ts.rtl) return;
        if (!P.messageWrap && P.newlineMode === "off") return;
        try {
            const res = TLF.recomposeMessage(this, ts.text);
            if (res) {
                ts.text = res.text;
                ts._tlAuto = res.auto;
                ts.height = this.calcTextHeight(ts);
            }
        } catch (e) {
            console.error(PLUGIN, e);
        }
    };
    const _processNewLine = Window_Message.prototype.processNewLine;
    Window_Message.prototype.processNewLine = function(ts) {
        const keepFast = ts._tlAuto && ts._tlAuto.has(ts.index - 1) && this._lineShowFast;
        _processNewLine.apply(this, arguments);
        if (keepFast) this._lineShowFast = true;
    };
    // pagination at the really visible height
    const _needsNewPage = Window_Message.prototype.needsNewPage;
    Window_Message.prototype.needsNewPage = function(ts) {
        const visibleH = Math.min(this.contents.height, this.innerHeight);
        if (!this.isEndOfText(ts) && ts.y + ts.height > visibleH) return true;
        return _needsNewPage.apply(this, arguments);
    };
    // continuation page keeps the current style
    const _newPage = Window_Message.prototype.newPage;
    Window_Message.prototype.newPage = function(ts) {
        const cont = ts && ts.index > 0 && this.contents;
        const style = cont ? { c: this.contents.textColor, o: this.contents.outlineColor, w: this.contents.outlineWidth, s: this.contents.fontSize } : null;
        _newPage.apply(this, arguments);
        if (style && ts._tlAuto && ts._tlAuto.size) {
            this.contents.textColor = style.c;
            this.contents.outlineColor = style.o;
            this.contents.outlineWidth = style.w;
            this.contents.fontSize = style.s;
            ts.height = this.calcTextHeight(ts);
        }
    };

    //-------------------------------------------------------------------------
    // 3) Single-line labels: compression <= MaxCompression, then a smaller font
    //-------------------------------------------------------------------------
    const winContents = Object.getOwnPropertyDescriptor(Window.prototype, "contents");
    Object.defineProperty(Window.prototype, "contents", {
        get: winContents.get,
        set: function(v) {
            if (v) v._tlOwner = this;
            winContents.set.call(this, v);
        },
        configurable: true
    });
    const _drawText = Bitmap.prototype.drawText;
    Bitmap.prototype.drawText = function(text, x, y, maxWidth, lineHeight, align) {
        if (!P.labelFit || this._tlNoFit || !(maxWidth > 0) || !isFinite(maxWidth) ||
            (this._tlOwner && this._tlOwner instanceof Window_Message)) {
            return _drawText.apply(this, arguments);
        }
        const s = String(text);
        const w = this.measureTextWidth(s);
        if (w <= maxWidth || w * P.maxCompression <= maxWidth) {
            return _drawText.apply(this, arguments); // fits, or engine compression within the limit
        }
        const size0 = this.fontSize;
        const min = Math.max(1, Math.floor(size0 * P.minFontScale));
        let size = size0;
        while (size > min) {
            size -= 0.5;
            this.fontSize = size;
            if (this.measureTextWidth(s) * P.maxCompression <= maxWidth) break;
        }
        TLF.stats.labelFits++;
        log("label fit", s, size0, "->", size);
        const r = _drawText.call(this, text, x, y, maxWidth, lineHeight, align);
        this.fontSize = size0;
        return r;
    };

    //-------------------------------------------------------------------------
    // 4) DTextPicture: a text picture must not run into what lies on its right on the same band:
    //    the next text picture, or an interface button (picture with a PictureCallCommon event),
    //    measured on its opaque pixels. A layer already opaque where the text starts is its plate.
    //-------------------------------------------------------------------------
    if (Sprite_Picture.prototype.makeDynamicBitmap) {
        const scanCache = new WeakMap();
        const isButton = id => {
            if (!$gameScreen.findPictureEvent) return false;
            for (let t = 1; t <= 15; t++) if ($gameScreen.findPictureEvent(id, t)) return true;
            return false;
        };
        // first opaque screen x >= xFrom on screen rows [y0, y1) of sprite sp; null if none; "plate" if opaque at xFrom
        const firstOpaque = (sp, xFrom, y0, y1) => {
            const bmp = sp.bitmap;
            if (!bmp || !bmp.isReady() || !bmp.width || sp.rotation) return null;
            const sx = sp.scale.x || 1, sy = sp.scale.y || 1;
            const left = sp.x - sp.anchor.x * bmp.width * sx;
            const top = sp.y - sp.anchor.y * bmp.height * sy;
            const by0 = Math.max(0, Math.floor((y0 - top) / sy));
            const by1 = Math.min(bmp.height, Math.ceil((y1 - top) / sy));
            const bx0 = Math.max(0, Math.floor((xFrom - left) / sx));
            if (by1 <= by0 || bx0 >= bmp.width) return null;
            const key = by0 + ":" + by1 + ":" + bx0;
            let c = scanCache.get(bmp);
            if (!c) { c = {}; scanCache.set(bmp, c); }
            if (!(key in c)) {
                let res = null;
                try {
                    const w = bmp.width - bx0, h = by1 - by0;
                    const data = bmp.context.getImageData(bx0, by0, w, h).data;
                    outer: for (let x = 0; x < w; x++) {
                        for (let y = 0; y < h; y++) {
                            if (data[(y * w + x) * 4 + 3] > 24) { res = x; break outer; }
                        }
                    }
                } catch (e) {
                    res = null;
                }
                c[key] = res;
            }
            // the bitmap is shared by every picture of the same file: cache bitmap columns, never screen x
            const col = c[key];
            return col === null ? null : col <= 8 ? "plate" : left + (bx0 + col) * sx;
        };
        const dTextLimit = function(sprite) {
            const pic = sprite.picture();
            if (!pic) return Infinity;
            const sx = pic.scaleX() / 100;
            const w0 = sprite.bitmap ? sprite.bitmap.width * sx : 0;
            const x0 = pic.x() - (pic.origin() === 1 ? w0 / 2 : 0);
            const h = (sprite.bitmap ? sprite.bitmap.height : 30) * (pic.scaleY() / 100);
            const y0 = pic.y() - (pic.origin() === 1 ? h / 2 : 0);
            let limit = Graphics.width - x0 - 2;
            const ss = SceneManager._scene && SceneManager._scene._spriteset;
            const container = ss && ss._pictureContainer;
            for (const sp of (container && container.children) || []) {
                if (!(sp instanceof Sprite_Picture) || sp === sprite || !sp.visible || sp.opacity === 0 || !sp.picture()) continue;
                if (sp.dTextInfo) {
                    const o = sp.picture();
                    const ow = sp.bitmap ? sp.bitmap.width * (o.scaleX() / 100) : 0;
                    const oh = sp.bitmap ? sp.bitmap.height * (o.scaleY() / 100) : h;
                    const ox = o.x() - (o.origin() === 1 ? ow / 2 : 0);
                    const oy = o.y() - (o.origin() === 1 ? oh / 2 : 0);
                    if (ox > x0 && oy < y0 + h && oy + oh > y0) limit = Math.min(limit, ox - x0 - P.dTextGap);
                } else if (isButton(sp._pictureId)) {
                    const fx = firstOpaque(sp, x0, y0, y0 + h);
                    if (typeof fx === "number") limit = Math.min(limit, fx - x0 - P.dTextGap);
                }
            }
            return Math.max(1, limit) / Math.max(0.01, sx);
        };
        // a template without letters once its codes are removed (counters: \V[n] + padding) is not
        // translated text: it keeps the game's own layout and is never fitted
        const translatedText = info => /[A-Za-z]/.test(String((info && info.value) || "")
            .replace(/[\\\x1b](?:[A-Za-z]+(?:\[[^\]]*\])?|[\s\S])/g, ""));
        const insertSize = (text, size) => {
            const m = /^((?:\x1b[A-Z]+\[[^\]]*\])*)/i.exec(text);
            const lead = m ? m[1] : "";
            return lead + "\x1bFS[" + size + "]" + text.slice(lead.length);
        };
        const _mdb = Sprite_Picture.prototype.makeDynamicBitmap;
        Sprite_Picture.prototype.makeDynamicBitmap = function() {
            this._tlScaleX = 1;
            _mdb.apply(this, arguments);
            if (!P.dTextFit || !this.bitmap || !translatedText(this.dTextInfo)) return;
            const pic = this.picture();
            const limit = dTextLimit(this);
            this._tlLimit = limit;
            const natural = this.bitmap.width;
            if (natural <= limit) return;
            if (natural * P.maxCompression <= limit) {
                this._tlScaleX = limit / natural;
                TLF.stats.dTextFits++;
                return;
            }
            const text = pic._dTextValue;
            const sm = /\x1bFS\[(\d+)\]/i.exec(text);
            const size0 = sm ? Number(sm[1]) : (this.dTextInfo.size || $gameSystem.mainFontSize());
            const min = Math.floor(size0 * P.minFontScale);
            for (let size = size0 - 1; size >= min; size--) {
                pic._dTextValue = insertSize(text, size);
                _mdb.apply(this, arguments);
                pic._dTextValue = text;
                if (this.bitmap.width * P.maxCompression <= limit || size === min) {
                    this._tlScaleX = Math.min(1, limit / this.bitmap.width);
                    break;
                }
            }
            TLF.stats.dTextFits++;
        };
        // a picture slot reused for an ordinary image must drop the squeeze of its former text picture
        const _loadBitmap = Sprite_Picture.prototype.loadBitmap;
        Sprite_Picture.prototype.loadBitmap = function() {
            this._tlScaleX = 1;
            this._tlLimit = undefined;
            _loadBitmap.apply(this, arguments);
        };
        const _updateScale = Sprite_Picture.prototype.updateScale;
        Sprite_Picture.prototype.updateScale = function() {
            _updateScale.apply(this, arguments);
            if (this.dTextInfo && this._tlScaleX && this._tlScaleX !== 1) this.scale.x *= this._tlScaleX;
        };
        // the neighbour set can change after a picture was built: re-check a few times per second
        const _spUpdate = Sprite_Picture.prototype.update;
        Sprite_Picture.prototype.update = function() {
            _spUpdate.apply(this, arguments);
            if (P.dTextFit && this.dTextInfo && this.bitmap && Graphics.frameCount % 15 === 0 && this.picture() &&
                translatedText(this.dTextInfo)) {
                const limit = dTextLimit(this);
                if (limit !== this._tlLimit && (this.bitmap.width * (this._tlScaleX || 1) > limit || (this._tlScaleX || 1) < 1)) {
                    this.makeDynamicBitmap();
                }
            }
        };
    }

    //-------------------------------------------------------------------------
    // 5) Optional: embedded font for symbols the main font lacks (♡, ♦)
    //-------------------------------------------------------------------------
    if (P.symbolFont) {
        const _mainFontFace = Game_System.prototype.mainFontFace;
        Game_System.prototype.mainFontFace = function() {
            const f = _mainFontFace.apply(this, arguments);
            return f.replace(/^(rmmz-mainfont)\s*,/, "$1, \"" + P.symbolFont + "\",");
        };
    }
})();
