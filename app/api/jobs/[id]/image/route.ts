import { readImage, respond } from '@/lib/jobs'

export function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return respond(async () => readImage(request, (await params).id))
}
