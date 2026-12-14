/**
 * Column sorting for each store's card table on the "Compra por Lista"
 * results screen (?view=cards/lista, after a search). A small icon in the
 * header of Card, Estoque, Comprar, R$ Unit. and R$ Total cycles that store's
 * rows through ascending, descending and the site's own order. The "Preço
 * Mínimo" column (lista-min-price.js) opens a small menu instead, with three
 * ways to sort by it: minimum price total, difference to the minimum, and
 * that difference as a percentage.
 *
 * Only the order of the row elements changes. Every native control on a row
 * (quantity input, "+", "X") addresses its card by the indices in the row's
 * own attributes and id (`item_<bloco>_<linha>`), never by its position on
 * screen, and the site doesn't redraw a store's rows after a change: a
 * removed row is taken out on its own, and a card raised from 0 units is
 * appended at the end. So after any change to the list, the active sort is
 * simply applied again (observarMudancasNaLista), which also puts such an
 * appended row in its place.
 *
 * Values come from the page's own result object (getListaResultado), not
 * from the text on screen. "R$ Total" is unit price times the current
 * quantity: the result's own `precoTotal` is the line total from the moment
 * of the search and doesn't follow later quantity changes.
 *
 * Sorting by "Preço Mínimo" first backfills, in one batch, the cards that
 * have no cached minimum yet (carregarPrecosMinimosFaltantes in
 * lista-min-price.js -- the same batch the "Carregar valores mínimos" button
 * runs). Cards still without a minimum after that go last, whichever the
 * direction.
 *
 * Depends on: content-utils.js (log, logNotShown, sendMessage, getSettings,
 * observarMudancasNaLista, SAMV_PURPLE, SAMV_PURPLE_HOVER), lista-defaults.js
 * (isListaCardsPage), lista-min-price.js (carregarPrecosMinimosFaltantes,
 * MIN_PRICE_MINIMA)
 */

const ordenacaoLog = (...args) => log("[Ordenação]", ...args);

const ORDENACAO_ICONE_CLASS = "lgm-ordenacao-icone";
const ORDENACAO_MENU_ID = "lgm-ordenacao-menu";
const ORDENACAO_DEBOUNCE_MS = 300;

/**
 * The sortable columns, found in each store's header row. `acha` runs before
 * the icon is added, so a label match still sees the plain header text.
 */
const ORDENACAO_COLUNAS = [
  { id: "card", rotulo: "Card", acha: (h) => ordenacaoCelulaPorTexto(h, (t) => t === "Card") },
  { id: "estoque", rotulo: "Estoque", acha: (h) => ordenacaoCelulaPorTexto(h, (t) => t === "Estoque") },
  { id: "comprar", rotulo: "Comprar", acha: (h) => h.querySelector(".cl-header-buy") },
  { id: "minimo", rotulo: "Preço Mínimo", acha: (h) => h.querySelector("[data-lgm-min-price-header]") },
  { id: "unit", rotulo: "R$ Unit.", acha: (h) => ordenacaoCelulaPorTexto(h, (t) => t.startsWith("R$ Unit")) },
  { id: "total", rotulo: "R$ Total", acha: (h) => h.querySelector(".preco-total-header") },
];

const ORDENACAO_MODOS_MINIMO = [
  { id: "total", rotulo: "Preço mínimo total" },
  { id: "diferenca", rotulo: "Diferença para o mínimo (R$)" },
  { id: "percentual", rotulo: "Diferença para o mínimo (%)" },
];

function ordenacaoCelulaPorTexto(header, teste) {
  return [...header.children].find((c) => teste(c.textContent.trim()));
}

// ── State ────────────────────────────────────────────────────────────────────
/**
 * One entry per store with an active sort, keyed by its block position
 * (the `<bloco>` in `#bloco_<bloco>` and `item_<bloco>_<linha>`):
 * { coluna, direcao (1 | -1), modo (Preço Mínimo only), ordemOriginal (row
 * ids in the site's own order), header (to notice a new search replacing
 * it), versao (bumped on every change, so a slower earlier run can tell it
 * was superseded) }.
 */
const ordenacaoPorLoja = new Map();

/** Set once the feature is on (settings), so lista-min-price.js's hook stays a no-op otherwise. */
let ordenacaoAtiva = false;

function posicaoDoHeader(header) {
  const bloco = header.closest('[id^="bloco_"]');
  return bloco ? Number(bloco.id.slice("bloco_".length)) : null;
}

function linhasDaLoja(posicao) {
  const itens = document.querySelector(`#bloco_${posicao} .itens`);
  if (!itens) return { itens: null, linhas: [] };
  return { itens, linhas: [...itens.children].filter((el) => el.id?.startsWith(`item_${posicao}_`)) };
}

// ── Sort keys ────────────────────────────────────────────────────────────────
/** null means "no value": always sorted last. */
function ordenacaoChave(estado, carta, minimos) {
  const preco = Number(carta.preco);
  const qtd = Number(carta.quantidade);
  switch (estado.coluna) {
    case "card":
      return (carta.nomePortuguesSA?.trim() || carta.nomeInglesSA || "").trim() || null;
    case "estoque":
      return Number(carta.iQuant);
    case "comprar":
      return qtd;
    case "unit":
      return preco;
    case "total":
      return preco * qtd;
    case "minimo": {
      const minimo = minimos?.[(carta.nomeInglesSA || "").trim()]?.priceMin;
      if (minimo == null) return null;
      if (estado.modo === "total") return minimo * qtd;
      if (estado.modo === "diferenca") return (preco - minimo) * qtd;
      // Basic lands have a synthetic R$ 0,00 minimum: no percentage exists.
      return minimo > MIN_PRICE_MINIMA ? (preco - minimo) / minimo : null;
    }
    default:
      return null;
  }
}

function ordenacaoComparar(a, b, direcao) {
  if (a == null || (typeof a === "number" && !Number.isFinite(a))) return b == null ? 0 : 1;
  if (b == null || (typeof b === "number" && !Number.isFinite(b))) return -1;
  const base = typeof a === "string" ? a.localeCompare(b, "pt-BR", { sensitivity: "base" }) : a - b;
  return base * direcao;
}

// ── Applying ─────────────────────────────────────────────────────────────────
/**
 * Puts the store's rows in the order its state asks for, moving elements only
 * when that order differs from the current one -- moving them is itself a
 * change observarMudancasNaLista reports, so the run it triggers must find
 * nothing left to do.
 */
async function aplicarOrdenacao(posicao, minimosJaCarregados) {
  const estado = ordenacaoPorLoja.get(posicao);
  if (!estado) return;
  const versao = estado.versao;

  let { itens, linhas } = linhasDaLoja(posicao);
  if (!itens) {
    logNotShown("Ordenação", `lista de cartas da loja (#bloco_${posicao} .itens) não encontrada`);
    return;
  }
  for (const el of linhas) if (!estado.ordemOriginal.includes(el.id)) estado.ordemOriginal.push(el.id);
  const posOriginal = (el) => estado.ordemOriginal.indexOf(el.id);

  let desejada;
  if (!estado.coluna) {
    desejada = [...linhas].sort((a, b) => posOriginal(a) - posOriginal(b));
  } else {
    const resultado = await sendMessage({ action: "getListaResultado" });
    const bloco = Object.values(resultado ?? {}).find((b) => b && Number(b.posicaoBloco) === posicao);
    if (!bloco) {
      logNotShown("Ordenação", `loja ${posicao} não encontrada no resultado da busca`);
      return;
    }
    let minimos = minimosJaCarregados;
    if (estado.coluna === "minimo" && !minimos) {
      const nomes = [...new Set((bloco.cartas ?? []).filter(Boolean).map((c) => (c.nomeInglesSA || "").trim()))];
      minimos = (await sendMessage({ action: "queryPrices", cards: nomes }))?.prices ?? {};
    }
    if (ordenacaoPorLoja.get(posicao)?.versao !== versao) return; // superseded while waiting

    const cartaPorId = new Map(
      (bloco.cartas ?? []).filter(Boolean).map((c) => [`item_${posicao}_${c.line}`, c]),
    );
    const chave = new Map(
      linhas.map((el) => {
        const carta = cartaPorId.get(el.id);
        return [el, carta ? ordenacaoChave(estado, carta, minimos) : null];
      }),
    );
    desejada = [...linhas].sort(
      (a, b) => ordenacaoComparar(chave.get(a), chave.get(b), estado.direcao) || posOriginal(a) - posOriginal(b),
    );
  }

  // Rows may have come or gone while the result was being read.
  ({ itens, linhas } = linhasDaLoja(posicao));
  desejada = desejada.filter((el) => linhas.includes(el)).concat(linhas.filter((el) => !desejada.includes(el)));
  if (desejada.every((el, i) => el === linhas[i])) return;
  for (const el of desejada) itens.appendChild(el);
}

/** Re-applies every active sort -- after a change to the list, a new row included. */
function reaplicarOrdenacoes() {
  ensureOrdenacaoIcones();
  for (const [posicao, estado] of ordenacaoPorLoja) {
    if (!estado.header.isConnected) {
      ordenacaoPorLoja.delete(posicao); // a new search replaced this store's table
      continue;
    }
    aplicarOrdenacao(posicao);
  }
}

/** Sets (or clears, with coluna null) a store's sort and applies it. */
async function definirOrdenacao(header, novo) {
  const posicao = posicaoDoHeader(header);
  if (posicao == null) return;
  const atual = ordenacaoPorLoja.get(posicao);
  const estado = {
    ordemOriginal: atual?.ordemOriginal ?? linhasDaLoja(posicao).linhas.map((el) => el.id),
    header,
    versao: (atual?.versao ?? 0) + 1,
    coluna: novo.coluna,
    direcao: novo.direcao ?? 1,
    modo: novo.modo,
  };
  ordenacaoPorLoja.set(posicao, estado);
  renderOrdenacaoIcones(header);

  let minimos;
  if (estado.coluna === "minimo") {
    const icone = header.querySelector(`.${ORDENACAO_ICONE_CLASS}[data-coluna="minimo"]`);
    if (icone) icone.textContent = "…";
    minimos = await carregarPrecosMinimosFaltantes();
    if (ordenacaoPorLoja.get(posicao)?.versao !== estado.versao) return;
    renderOrdenacaoIcones(header);
  }
  await aplicarOrdenacao(posicao, minimos);

  // Back to the site's own order: nothing left to keep applying.
  if (!estado.coluna && ordenacaoPorLoja.get(posicao)?.versao === estado.versao) ordenacaoPorLoja.delete(posicao);
  ordenacaoLog(
    estado.coluna
      ? `Loja ${posicao}: ${estado.coluna}${estado.modo ? `/${estado.modo}` : ""} ${estado.direcao > 0 ? "crescente" : "decrescente"}.`
      : `Loja ${posicao}: ordem original.`,
  );
}

// ── Header icons ─────────────────────────────────────────────────────────────
function textoDoIcone(estado, coluna) {
  if (estado?.coluna !== coluna) return "⇅";
  return estado.direcao > 0 ? "▲" : "▼";
}

function renderOrdenacaoIcones(header) {
  const estado = ordenacaoPorLoja.get(posicaoDoHeader(header));
  for (const icone of header.querySelectorAll(`.${ORDENACAO_ICONE_CLASS}`)) {
    const coluna = icone.dataset.coluna;
    icone.textContent = textoDoIcone(estado, coluna);
    icone.style.opacity = estado?.coluna === coluna ? "1" : "0.55";
    const modo = coluna === "minimo" && estado?.coluna === "minimo"
      ? ORDENACAO_MODOS_MINIMO.find((m) => m.id === estado.modo)?.rotulo
      : null;
    icone.title = modo ? `Ordenado por: ${modo}` : "Ordenar";
  }
}

function buildOrdenacaoIcone(coluna) {
  const icone = document.createElement("span");
  icone.className = ORDENACAO_ICONE_CLASS;
  icone.dataset.coluna = coluna;
  icone.setAttribute("role", "button");
  icone.style.cssText =
    `margin-left: 3px; cursor: pointer; color: ${SAMV_PURPLE}; font-size: 11px; font-weight: 700; ` +
    "user-select: none; display: inline-block; min-width: 10px; text-align: center;";
  icone.addEventListener("mouseenter", () => (icone.style.color = SAMV_PURPLE_HOVER));
  icone.addEventListener("mouseleave", () => (icone.style.color = SAMV_PURPLE));
  icone.addEventListener("click", (e) => {
    e.stopPropagation();
    const header = icone.closest(".row.header");
    if (coluna === "minimo") {
      abrirMenuOrdenacaoMinimo(icone, header);
      return;
    }
    // Ascending, then descending, then the site's own order.
    const estado = ordenacaoPorLoja.get(posicaoDoHeader(header));
    if (estado?.coluna !== coluna) definirOrdenacao(header, { coluna, direcao: 1 });
    else if (estado.direcao > 0) definirOrdenacao(header, { coluna, direcao: -1 });
    else definirOrdenacao(header, { coluna: null });
  });
  return icone;
}

/** Adds the icons to every store header that doesn't have them yet (a header can gain its "Preço Mínimo" cell later). */
function ensureOrdenacaoIcones() {
  for (const header of document.querySelectorAll("#meucarrinho .row.header")) {
    if (posicaoDoHeader(header) == null) continue;
    let adicionou = false;
    for (const coluna of ORDENACAO_COLUNAS) {
      if (header.querySelector(`.${ORDENACAO_ICONE_CLASS}[data-coluna="${coluna.id}"]`)) continue;
      const celula = coluna.acha(header);
      if (!celula) {
        // "Preço Mínimo" only exists while its own column is on.
        if (coluna.id !== "minimo" && !header.dataset.lgmOrdenacaoAvisado) {
          header.dataset.lgmOrdenacaoAvisado = "1";
          logNotShown("Ordenação", `coluna "${coluna.rotulo}" não encontrada no cabeçalho da loja`);
        }
        continue;
      }
      celula.dataset.lgmCol = coluna.id;
      // Keeps a one-word label and its icon on the same line; "Preço Mínimo"
      // still breaks between its two words, with the icon after the second.
      if (coluna.id !== "minimo") celula.style.whiteSpace = "nowrap";
      celula.appendChild(buildOrdenacaoIcone(coluna.id));
      adicionou = true;
    }
    if (adicionou) renderOrdenacaoIcones(header);
  }
  ajustarLargurasDasColunas();
}

// ── Column widths ────────────────────────────────────────────────────────────
/**
 * At 1/12 of the table each, "Estoque", "Comprar" and "Preço Mínimo" are too
 * narrow for their label plus the icon, which then drops to a line of its
 * own. These rules give them a little of the "Card" column's width (its
 * label is short and its cells have room to spare), on the header and on
 * every row alike so the columns stay aligned. The shares add up to the same
 * 12 columns as the site's own grid, with or without "Preço Mínimo":
 *   with it    -- Card 5 -> 4.4, Estoque 1 -> 1.2, Comprar 1 -> 1.2, Mínimo 1 -> 1.2
 *   without it -- Card 5 -> 4.7, Estoque stays 2,  Comprar 1 -> 1.3
 *
 * Only while the table is laid out in columns (see ajustarLargurasDasColunas):
 * on a narrow screen the site stacks the cells instead and the rules stay off.
 */
const ORDENACAO_LARGURAS_CLASS = "lgm-ordenacao-larguras";
const ORDENACAO_LARGURAS_STYLE_ID = "lgm-ordenacao-larguras-style";

function ordenacaoLarguraCss(seletores, porcentagem) {
  return `${seletores.join(", ")} { flex: 0 0 ${porcentagem}% !important; max-width: ${porcentagem}% !important; }`;
}

function ensureOrdenacaoLargurasStyle() {
  if (document.getElementById(ORDENACAO_LARGURAS_STYLE_ID)) return;
  const raiz = `#meucarrinho.${ORDENACAO_LARGURAS_CLASS}`;
  const comMinimo = `${raiz} .row:has(> .lgm-min-price-cell, > [data-lgm-min-price-header])`;
  const semMinimo = `${raiz} .row:not(:has(> .lgm-min-price-cell, > [data-lgm-min-price-header]))`;
  const celulas = (linha, classeDaLinha, coluna) => [`${linha} > .${classeDaLinha}`, `${linha} > [data-lgm-col="${coluna}"]`];
  const style = document.createElement("style");
  style.id = ORDENACAO_LARGURAS_STYLE_ID;
  style.textContent = [
    ordenacaoLarguraCss(celulas(comMinimo, "item-card", "card"), 36.6667),
    ordenacaoLarguraCss(
      [
        ...celulas(comMinimo, "item-estoque", "estoque"),
        ...celulas(comMinimo, "item-qty", "comprar"),
        ...celulas(comMinimo, "lgm-min-price-cell", "minimo"),
      ],
      10,
    ),
    ordenacaoLarguraCss(celulas(semMinimo, "item-card", "card"), 39.1667),
    ordenacaoLarguraCss(celulas(semMinimo, "item-qty", "comprar"), 10.8333),
  ].join("\n");
  document.head.appendChild(style);
}

/**
 * Turns the width rules on for each store table laid out in columns, and off
 * for one the site is showing stacked: in the stacked layout the "Card"
 * header cell spans the whole row (max-width 100%), in the column one it
 * doesn't. Measured with the rules off, since they set that same width.
 * Runs on list changes and window resizes only.
 */
function ajustarLargurasDasColunas() {
  ensureOrdenacaoLargurasStyle();
  for (const header of document.querySelectorAll("#meucarrinho .row.header")) {
    const carrinho = header.closest("#meucarrinho");
    const card = header.querySelector('[data-lgm-col="card"]');
    if (!carrinho || !card) continue;
    carrinho.classList.remove(ORDENACAO_LARGURAS_CLASS);
    if (getComputedStyle(card).maxWidth !== "100%") carrinho.classList.add(ORDENACAO_LARGURAS_CLASS);
  }
}

// ── "Preço Mínimo" menu ──────────────────────────────────────────────────────
function fecharMenuOrdenacao() {
  document.getElementById(ORDENACAO_MENU_ID)?.remove();
}

function abrirMenuOrdenacaoMinimo(icone, header) {
  const jaAberto = document.getElementById(ORDENACAO_MENU_ID);
  fecharMenuOrdenacao();
  if (jaAberto?.dataset.posicao === String(posicaoDoHeader(header))) return; // second click closes it

  const estado = ordenacaoPorLoja.get(posicaoDoHeader(header));
  const menu = document.createElement("div");
  menu.id = ORDENACAO_MENU_ID;
  menu.dataset.posicao = String(posicaoDoHeader(header));
  menu.style.cssText =
    "position: fixed; z-index: 10000; background: #fff; border: 1px solid " + SAMV_PURPLE + "; " +
    "border-radius: 6px; box-shadow: 0 4px 14px rgba(0,0,0,0.2); padding: 6px 0; font-size: 12px; " +
    "font-family: inherit; color: #222; min-width: 230px;";

  const titulo = document.createElement("div");
  titulo.textContent = "Ordenar por preço mínimo";
  titulo.style.cssText = `padding: 2px 10px 6px; font-weight: 700; color: ${SAMV_PURPLE};`;
  menu.appendChild(titulo);

  const botaoDirecao = (modo, direcao) => {
    const b = document.createElement("span");
    b.setAttribute("role", "button");
    b.textContent = direcao > 0 ? "▲" : "▼";
    b.title = direcao > 0 ? "Crescente" : "Decrescente";
    const ativo = estado?.coluna === "minimo" && estado.modo === modo && estado.direcao === direcao;
    b.style.cssText =
      `cursor: pointer; padding: 1px 6px; border-radius: 3px; font-weight: 700; ` +
      (ativo ? `background: ${SAMV_PURPLE}; color: #fff;` : `color: ${SAMV_PURPLE};`);
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      fecharMenuOrdenacao();
      definirOrdenacao(header, { coluna: "minimo", modo, direcao });
    });
    return b;
  };

  for (const modo of ORDENACAO_MODOS_MINIMO) {
    const linha = document.createElement("div");
    linha.style.cssText = "display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 3px 10px;";
    const rotulo = document.createElement("span");
    rotulo.textContent = modo.rotulo;
    linha.appendChild(rotulo);
    const direcoes = document.createElement("span");
    direcoes.style.cssText = "display: flex; gap: 2px;";
    direcoes.append(botaoDirecao(modo.id, 1), botaoDirecao(modo.id, -1));
    linha.appendChild(direcoes);
    menu.appendChild(linha);
  }

  if (estado?.coluna) {
    const original = document.createElement("div");
    original.setAttribute("role", "button");
    original.textContent = "Ordem original";
    original.style.cssText = `cursor: pointer; padding: 6px 10px 2px; margin-top: 4px; border-top: 1px solid #eee; color: ${SAMV_PURPLE};`;
    original.addEventListener("click", (e) => {
      e.stopPropagation();
      fecharMenuOrdenacao();
      definirOrdenacao(header, { coluna: null });
    });
    menu.appendChild(original);
  }

  document.body.appendChild(menu);
  const r = icone.getBoundingClientRect();
  const left = Math.max(6, Math.min(r.left + r.width / 2 - menu.offsetWidth / 2, window.innerWidth - menu.offsetWidth - 6));
  menu.style.top = `${r.bottom + 6}px`;
  menu.style.left = `${left}px`;
}

/** Called by lista-min-price.js each time its column is (re)drawn, so a header that just gained its "Preço Mínimo" cell gets the icon there too. */
function ordenacaoAposColunaMinimo() {
  if (!ordenacaoAtiva) return;
  ensureOrdenacaoIcones();
}

// ── Init ─────────────────────────────────────────────────────────────────────

function initListaOrdenacao() {
  if (!isListaCardsPage()) return;
  getSettings().then((settings) => {
    if (settings?.addOrdenacaoLista === false) {
      logNotShown("Ordenação", "desabilitado nas configurações (addOrdenacaoLista = false)");
      return;
    }
    ordenacaoAtiva = true;
    ensureOrdenacaoIcones();
    observarMudancasNaLista(reaplicarOrdenacoes, ORDENACAO_DEBOUNCE_MS);

    document.addEventListener("click", (e) => {
      if (!e.target.closest?.(`#${ORDENACAO_MENU_ID}`)) fecharMenuOrdenacao();
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") fecharMenuOrdenacao();
    });
    window.addEventListener("scroll", fecharMenuOrdenacao, { passive: true });
    let redimensionar = null;
    window.addEventListener("resize", () => {
      clearTimeout(redimensionar);
      redimensionar = setTimeout(ajustarLargurasDasColunas, 200);
    });
  });
}

initListaOrdenacao();
