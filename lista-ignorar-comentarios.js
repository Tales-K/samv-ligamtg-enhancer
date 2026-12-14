/**
 * Lines starting with "#" in the card list textarea of "Compra por Lista"
 * (?view=cards/lista) are treated as comments: they're removed from the
 * textarea right before the list is submitted, so a list copied with its
 * "# Loja ..." section titles (lista-copy-button.js, compras-copy-button.js)
 * can be pasted back as is.
 *
 * Runs on the click of whichever native button submits the list -- "Próximo"
 * when the list is its own wizard step, "Pesquisar" (#btPesquisar) when the
 * list and the search button share one step -- in the capture phase on the
 * document, so the textarea is already clean when the button's own handler
 * reads it. The edit is announced with the same events a user's
 * typing produces (input/change, then blur), like lista-clear-caracteristicas.js.
 *
 * Depends on: content-utils.js (log, logNotShown), lista-defaults.js
 * (isListaCardsPage)
 */

const SEL_LISTA_TEXTAREA = "textarea#card_list";
const ROTULO_PROXIMO = "Próximo";
const ID_PESQUISAR = "btPesquisar";

/** The native control the click landed on, when it's one that submits the list. */
function botaoQueEnviaALista(alvo) {
  const pesquisar = alvo.closest?.(`#${ID_PESQUISAR}`);
  if (pesquisar) return pesquisar;
  const botao = alvo.closest?.(".botao");
  return botao && (botao.value || botao.textContent).trim() === ROTULO_PROXIMO ? botao : null;
}

/** The text without its comment lines; null when there's none to remove. */
function semLinhasDeComentario(text) {
  const linhas = text.split("\n");
  const mantidas = linhas.filter((linha) => !linha.trimStart().startsWith("#"));
  return mantidas.length === linhas.length ? null : mantidas.join("\n");
}

function removerComentariosDaLista() {
  const textarea = document.querySelector(SEL_LISTA_TEXTAREA);
  if (!textarea) {
    logNotShown("Ignorar linhas com #", `lista de cards ("${SEL_LISTA_TEXTAREA}") não encontrada no envio da lista`);
    return;
  }
  const limpo = semLinhasDeComentario(textarea.value);
  if (limpo == null) return;

  const removidas = textarea.value.split("\n").length - limpo.split("\n").length;
  textarea.value = limpo;
  textarea.dispatchEvent(new Event("input", { bubbles: true }));
  textarea.dispatchEvent(new Event("change", { bubbles: true }));
  textarea.dispatchEvent(new FocusEvent("blur"));
  log(`Ignorar linhas com #: ${removidas} linha(s) removida(s) da lista antes da busca.`);
}

function initIgnorarComentariosNaLista() {
  if (!isListaCardsPage()) return;
  chrome.runtime.sendMessage({ action: "getSettings" }, (settings) => {
    if (settings?.ignorarComentariosNaLista === false) {
      logNotShown("Ignorar linhas com #", "desabilitado nas configurações (ignorarComentariosNaLista = false)");
      return;
    }
    document.addEventListener(
      "click",
      (e) => {
        if (botaoQueEnviaALista(e.target)) removerComentariosDaLista();
      },
      true,
    );
  });
}

initIgnorarComentariosNaLista();
