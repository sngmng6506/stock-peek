// Explicit, offline operator action. Generate a one-time invite and a SQL
// statement containing only its SHA-256 digest. Never commit or log the code.
import { createHash, randomBytes } from 'node:crypto'
const args = process.argv.slice(2)
if (args.length && (args.length !== 2 || args[0] !== '--days')) {
  process.stderr.write('Usage: node scripts/create-report-invite.mjs [--days 1..90]\n')
  process.exit(1)
}
const days = args.length ? Number(args[1]) : 30
if (!Number.isSafeInteger(days) || days < 1 || days > 90) {
  process.stderr.write('Days must be an integer between 1 and 90.\n')
  process.exit(1)
}
const invite = randomBytes(32).toString('base64url')
const hash = createHash('sha256').update(invite).digest('hex')
const expires = new Date(Date.now() + days * 86400000).toISOString()
process.stderr.write(
  'PRIVATE invite (share securely with exactly one user; do not commit): ' + invite + '\n'
)
process.stdout.write(
  `INSERT INTO report_beta_invites (invite_hash, expires_at) VALUES ('${hash}', '${expires}');\n`
)
