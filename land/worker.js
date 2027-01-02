// Only for what is not one of the files: a bare 404. The files themselves are static assets and never run this.
export default { fetch: () => new Response(null, { status: 404, headers: { "access-control-allow-origin": "*", "cache-control": "no-store" } }) };
