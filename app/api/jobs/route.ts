import { createJob, readCurrentJob, respond } from '@/lib/jobs'

export function GET(request: Request) {
  return respond(() => readCurrentJob(request))
}

export function POST(request: Request) {
  return respond(() => createJob(request))
}
