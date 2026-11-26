/* Requisições HTTP (fetch) com timeout, cancelamento e erros padronizados.
 *
 *   Http.request(url, { method, headers, body, json, timeout, signal }) → { status, headers, data }
 *   Http.post(url, json, opts)
 *
 * `json` serializa o corpo e põe o content-type. A resposta é decodificada como JSON quando
 * possível; senão `data` é o texto. Erros não têm texto: são `HttpError` com `code` e `params`,
 * traduzidos pela chave `errors.<code>` (igual ao GitError). O cancelamento pelo `signal` de
 * quem chamou relança o AbortError original (`Http.isAbort(e)`), para a interface ignorá-lo.
 * Não depende do DOM.
 */
(function () {
  'use strict';

  class HttpError extends Error {
    constructor(code, params = {}, extra = {}) {
      super(code);
      this.name = 'HttpError';
      this.code = code;
      this.params = params;
      Object.assign(this, extra);
    }
  }

  const isAbort = (e) => !!e && e.name === 'AbortError';

  const hostOf = (url) => {
    try { return new URL(url).host; } catch { return String(url); }
  };

  // Mensagem de erro do corpo da resposta. OpenAI, Anthropic e Google usam { error: { message } };
  // o Google às vezes devolve um array com esse objeto.
  function errorDetail(data, text) {
    const d = Array.isArray(data) ? data[0] : data;
    const msg = d && typeof d === 'object' && ((d.error && (d.error.message || d.error)) || d.message);
    const s = typeof msg === 'string' ? msg : text || '';
    return s.length > 400 ? s.slice(0, 400) + '…' : s;
  }

  function statusError(status, data, text) {
    const params = { status, message: errorDetail(data, text) };
    const extra = { status, data };
    if (status === 401 || status === 403) return new HttpError('httpUnauthorized', params, extra);
    if (status === 429) return new HttpError('httpRateLimit', params, extra);
    return new HttpError('httpStatus', params, extra);
  }

  async function request(url, opts = {}) {
    const { method = 'GET', timeout = 0, signal } = opts;
    let { headers = {}, body } = opts;
    if (opts.json !== undefined) {
      body = JSON.stringify(opts.json);
      headers = { 'content-type': 'application/json', ...headers };
    }

    // Um AbortController próprio junta o timeout e o signal de quem chamou.
    const ctrl = new AbortController();
    let timedOut = false;
    const timer = timeout ? setTimeout(() => { timedOut = true; ctrl.abort(); }, timeout) : 0;
    const onAbort = () => ctrl.abort();
    if (signal) {
      if (signal.aborted) ctrl.abort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }

    try {
      const res = await fetch(url, { method, headers, body, signal: ctrl.signal });
      const text = await res.text();
      let data = text;
      if (text) {
        try { data = JSON.parse(text); } catch { /* fica o texto */ }
      }
      if (!res.ok) throw statusError(res.status, data, text);
      return { status: res.status, headers: res.headers, data };
    } catch (e) {
      if (e instanceof HttpError) throw e;
      if (isAbort(e)) {
        if (timedOut) throw new HttpError('httpTimeout', { host: hostOf(url), seconds: Math.round(timeout / 1000) });
        throw e;
      }
      // fetch rejeita com TypeError em falha de rede, DNS ou bloqueio de CORS.
      throw new HttpError('httpNetwork', { host: hostOf(url), message: e && e.message ? e.message : String(e) });
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
    }
  }

  const post = (url, json, opts = {}) => request(url, { ...opts, method: 'POST', json });

  window.Http = { request, post, HttpError, isAbort };
})();
