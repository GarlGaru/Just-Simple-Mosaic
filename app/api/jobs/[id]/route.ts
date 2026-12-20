import { respond, updateJob } from '@/lib/jobs'

export function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return respond(async () => updateJob(request, (await params).id))
}
