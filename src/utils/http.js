class HttpError extends Error {
  constructor(status, message, details) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

// Route wrapper for Express 4, which does not forward rejected promises.
const route = handler => (req, res, next) => {
  Promise.resolve().then(() => handler(req, res, next)).catch(next);
};

async function fetchUpstream(url, options, name, timeout = 15_000) {
  try {
    return await fetch(url, {
      ...options,
      redirect: 'error',
      signal: AbortSignal.timeout(timeout)
    });
  } catch {
    throw new HttpError(502, `${name} unavailable`);
  }
}

async function readUpstreamJson(response, name) {
  try {
    return await response.json();
  } catch {
    throw new HttpError(502, `${name} returned an invalid response`);
  }
}

module.exports = { HttpError, route, fetchUpstream, readUpstreamJson };
