import { createReportApi } from '../functions/api/report.js'
import { requireUser } from './auth.js'
import { db, fail, flag, intVar } from './util.js'

export const v3Enabled = (env) =>
  flag(env, 'PRO_ENABLED') &&
  flag(env, 'PRO_REPORTS_ENABLED') &&
  flag(env, 'PRO_REPORTS_V3_ENABLED') &&
  flag(env, 'REPORTS_ENABLED')

// The subject comes exclusively from the bearer session. Share the v3
// validation, encrypted replay, cost ceiling and official evidence pipeline.
export async function createProReport(request, env, deps) {
  if (!v3Enabled(env)) return fail(503, 'ERR_REPORT_DISABLED')
  const user = await requireUser(request, env, deps)
  const migration = await db(env)
    .prepare(
      "SELECT count(*) AS n FROM sqlite_master WHERE type='trigger' AND tbl_name='report_requests' AND name IN ('pro_report_reserve','pro_report_finish')"
    )
    .first()
  if (migration?.n !== 2) return fail(503, 'ERR_REPORT_CONFIG')
  const generate = createReportApi({
    fetchImpl: deps.fetchImpl,
    collectorFactory: deps.collectorFactory,
    narratorFactory: deps.narratorFactory,
    now: () => new Date(deps.now),
    proUserId: user.id,
    dailyRequests: intVar(env, 'PRO_USER_DAILY_LIMIT', 20, 1, 200),
    globalRequests: intVar(env, 'PRO_GLOBAL_DAILY_LIMIT', 300, 1, 100000)
  })
  return generate({ request, env })
}
