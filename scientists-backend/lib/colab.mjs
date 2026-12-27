// Colab GPU remote inference endpoint helper for scientists-backend.
//
// Zero external dependencies (Node built-ins only). When SCI_BACKEND=colab and
// SCI_COLAB_URL is configured, routes Ollama-compatible API calls (/api/chat,
// /api/tags) to the remote Colab GPU server with optional Bearer authentication.
// Never logs or returns SCI_COLAB_API_KEY.

import { config } from '../config.mjs';

export function isColabEnabled() {
  return Boolean(config.colab && config.colab.enabled && config.colab.baseUrl);
}

export function getActiveBackendName() {
  return isColabEnabled() ? 'colab' : 'ollama';
}

export function getInferenceBaseUrl() {
  const raw = isColabEnabled() ? config.colab.baseUrl : config.ollama.baseUrl;
  return String(raw || 'http://127.0.0.1:11434').replace(/\/+$/, '');
}

export function buildInferenceHeaders(extra = {}) {
  const headers = { ...extra };
  if (isColabEnabled() && config.colab.apiKey) {
    headers.Authorization = `Bearer ${config.colab.apiKey}`;
  }
  return headers;
}

export function getColabModelOverride(lang) {
  if (!isColabEnabled() || !config.colab.models) return '';
  return String(config.colab.models[lang] || '').trim();
}

export function colabHealthSummary() {
  const active = isColabEnabled();
  return {
    activeBackend: getActiveBackendName(),
    colabEnabled: active,
    colabEndpointConfigured: Boolean(config.colab && config.colab.baseUrl),
    colabAuthConfigured: Boolean(config.colab && config.colab.apiKey),
    thinkEnabled: Boolean(config.colab && config.colab.ollamaThink),
  };
}
