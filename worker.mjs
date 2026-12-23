/**
 * Cloudflare Worker para "Mi Plan Diario - Julianys"
 * Protege tu clave de Gemini (guardada como Secret: GEMINI_API_KEY)
 * y permite llamadas gratuitas y seguras desde tu app web en Netlify.
 */

const ALLOWED_ORIGINS = ['*']; // Cuando tengas tu dominio de Netlify, puedes cambiar '*' por tu URL exacta.

function corsHeaders(origin) {
  return {
    'Access-Control-Allow-Origin': ALLOWED_ORIGINS.includes('*') ? '*' : (origin || '*'),
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Content-Type': 'application/json; charset=utf-8',
  };
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '*';

    // Responder preflight CORS
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(origin) });
    }

    if (request.method !== 'POST') {
      return new Response(JSON.stringify({ error: 'Usa POST para hablar con el Coach.' }), {
        status: 405,
        headers: corsHeaders(origin),
      });
    }

    if (!env.GEMINI_API_KEY) {
      return new Response(JSON.stringify({ error: 'Falta configurar GEMINI_API_KEY en los Secrets del Worker.' }), {
        status: 500,
        headers: corsHeaders(origin),
      });
    }

    try {
      const payload = await request.json();

      // Validación mínima de estructura
      if (!payload || !Array.isArray(payload.contents)) {
        return new Response(JSON.stringify({ error: 'El cuerpo debe incluir el arreglo "contents".' }), {
          status: 400,
          headers: corsHeaders(origin),
        });
      }

      const modelsToTry = [
        'gemini-2.0-flash',
        'gemini-2.5-flash-lite',
        'gemini-2.5-flash',
      ];

      // Helper para construir generationConfig sin responseSchema si el modelo se satura
      const baseGenConfig = payload.generationConfig || { responseMimeType: 'application/json' };
      const lightGenConfig = { ...baseGenConfig };
      delete lightGenConfig.responseSchema;

      let lastStatus = 503;
      let lastText = JSON.stringify({ error: 'Todos los modelos están ocupados en este momento.' });

      for (const model of modelsToTry) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 20000);
        try {
          const apiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(env.GEMINI_API_KEY)}`;
          const upstreamRes = await fetch(apiUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: controller.signal,
            body: JSON.stringify({
              contents: payload.contents,
              systemInstruction: payload.systemInstruction,
              generationConfig: lightGenConfig,
            }),
          });
          const responseText = await upstreamRes.text();
          if (upstreamRes.ok) {
            return new Response(responseText, {
              status: 200,
              headers: corsHeaders(origin),
            });
          }
          lastStatus = upstreamRes.status;
          lastText = responseText;
          if (upstreamRes.status === 400 || upstreamRes.status === 401 || upstreamRes.status === 403) {
            return new Response(responseText, {
              status: upstreamRes.status,
              headers: corsHeaders(origin),
            });
          }
        } catch (err) {
          lastStatus = err?.name === 'AbortError' ? 504 : 503;
          lastText = JSON.stringify({ error: err?.message || 'Timeout al conectar con Gemini' });
        } finally {
          clearTimeout(timer);
        }
      }

      return new Response(lastText, {
        status: lastStatus,
        headers: corsHeaders(origin),
      });
    } catch (err) {
      return new Response(
        JSON.stringify({ error: 'Error interno en el Worker', detail: err?.message || String(err) }),
        { status: 500, headers: corsHeaders(origin) }
      );
    }
  },
};
