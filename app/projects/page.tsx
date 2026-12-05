import type { Metadata } from 'next'
import { ProjectConsole } from '@/components/project-console'


export const metadata: Metadata = {
  title: 'Project Console | SatsRelay',
  description: 'Manage Mezo gas sponsorship, project spending rules, and charges.',
}

export default function ProjectsPage() {
  return <ProjectConsole />
}
