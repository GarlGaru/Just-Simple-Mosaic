import { createJob, respond } from '@/lib/jobs'

export function POST(request: Request) {
  return respond(() => createJob(request))
}
