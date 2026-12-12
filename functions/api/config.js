// The GA4 measurement ID is public. No service credentials are used.
const defaultId = ''
export function onRequestGet({env}) {
  const id = env.GA_MEASUREMENT_ID || defaultId
  return Response.json({measurementId:/^G-[A-Z0-9]{6,16}$/.test(id)?id:''},
    {headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}})
}
