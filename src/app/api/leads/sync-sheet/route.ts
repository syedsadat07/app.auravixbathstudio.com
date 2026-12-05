import { NextResponse } from 'next/server'
import { requireUser, jsonError, ApiError } from '@/lib/auth'
import { syncLeadsFromGoogleSheet } from '@/lib/google-sheets-leads'

export const dynamic = 'force-dynamic'

/** POST /api/leads/sync-sheet — Syncs new leads from configured Google Sheet or Apps Script Feed URL. */
export async function POST() {
  try {
    const user = await requireUser()
    const result = await syncLeadsFromGoogleSheet({
      id: user.id,
      name: user.name,
      role: user.role,
    })
    return NextResponse.json({ ok: true, ...result })
  } catch (e) {
    if (e instanceof Error && e.message.includes('Google Sheet is private')) {
      return jsonError(new ApiError(422, e.message))
    }
    return jsonError(e)
  }
}
