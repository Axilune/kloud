import {
  dockerfileFrameworks,
  dockerfileTemplate,
  type DockerfileFramework,
} from '@kloud/protocol/dockerfiles'

interface Package {
  packageManager?: string
  workspaces?: unknown
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
  scripts?: Record<string, string>
}
export function suggestDockerfile(
  files: Record<string, string | null>,
  appRoot = '.',
  context = '.',
) {
  const parse = (path: string): Package => {
    try {
      return JSON.parse(files[path] ?? '{}')
    } catch {
      return {}
    }
  }
  const prefix = appRoot === '.' ? '' : `${appRoot}/`
  const root = parse('package.json'),
    app = parse(`${prefix}package.json`)
  const dependencies = { ...app.dependencies, ...app.devDependencies }
  const pnpm =
    root.packageManager?.startsWith('pnpm@') ||
    files['pnpm-lock.yaml'] != null ||
    files[`${prefix}pnpm-lock.yaml`] != null
  const npm =
    root.packageManager?.startsWith('npm@') ||
    files['package-lock.json'] != null ||
    files[`${prefix}package-lock.json`] != null
  const manager = pnpm ? 'pnpm' : npm ? 'npm' : null
  // SvelteKit projects also depend on Vite, so it has to be checked first.
  const framework: DockerfileFramework | null = dependencies.next
    ? 'next'
    : dependencies['@sveltejs/kit']
      ? 'svelte'
      : dependencies.vite
        ? 'vite'
        : app.scripts?.start
          ? 'node'
          : null
  const workspace = Boolean(
    root.workspaces || files['pnpm-workspace.yaml'] != null,
  )
  const evidence = [
    manager
      ? `${manager} detected from packageManager/lockfile evidence.`
      : 'No supported npm/pnpm lockfile detected.',
    framework
      ? `${dockerfileFrameworks[framework].label} detected in the selected app.`
      : 'No framework inferred from the package manager.',
    workspace
      ? 'Root workspace metadata detected.'
      : 'No root workspace metadata detected.',
  ]
  const warnings = [
    'Commit a .dockerignore excluding .git, node_modules, .env files, local credentials, and build output.',
    'Private package credentials must be provided as the npmrc BuildKit secret, never ARG/ENV token literals.',
  ]
  if (!manager || !files[`${prefix}package.json`])
    return { evidence, warnings, manager, framework, dockerfile: null }
  if (context !== '.' && workspace) {
    warnings.push(
      'A monorepo workspace normally needs repository-root build context. Select context “.” before using this suggestion.',
    )
    return { evidence, warnings, manager, framework, dockerfile: null }
  }
  if (context !== '.' && context !== appRoot) {
    warnings.push(
      'The selected context does not match the app root or repository root. Configure it explicitly before generating a Dockerfile.',
    )
    return { evidence, warnings, manager, framework, dockerfile: null }
  }
  const relativeApp = context === appRoot ? '.' : appRoot
  if (!app.scripts?.build && framework !== 'node')
    warnings.push(
      'No build script was detected. Edit the build step to match this application.',
    )
  if (framework === 'svelte' && !dependencies['@sveltejs/adapter-node'])
    warnings.push(
      'Add @sveltejs/adapter-node and select it in svelte.config.js, so the build creates a server.',
    )
  if (!framework)
    warnings.push(
      'No start script was detected. Add or edit the production start command before committing.',
    )
  return {
    evidence,
    warnings,
    manager,
    framework,
    dockerfile: dockerfileTemplate({
      framework: framework ?? 'node',
      manager,
      app: relativeApp,
    }),
  }
}
