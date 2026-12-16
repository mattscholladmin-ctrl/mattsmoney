// Gives the signed-in owner the phone widget key, so setting up the
// Scriptable widget is just copy and paste. The key can only read Safe to
// Spend and record bill payments.
import { getUserFromRequest, adminClient } from '../src/lib/googleServer.js'
import { uidOf, widgetKey } from '../src/lib/grokApi.js'

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store')
  const user = await getUserFromRequest(req)
  if (!user) return res.status(401).json({ error: 'unauthorized' })
  const key = widgetKey()
  if (!key) return res.status(503).json({ error: 'The connector key is not set up yet.' })
  let owner
  try {
    owner = await uidOf(adminClient())
  } catch (e) {
    return res.status(500).json({ error: e instanceof Error ? e.message : 'failed' })
  }
  if (owner !== user.id) return res.status(403).json({ error: 'Only the account owner can get this key.' })
  return res.status(200).json({ key })
}
