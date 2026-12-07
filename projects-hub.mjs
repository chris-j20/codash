export function hubAction(project) {
  if (project?.controls?.start !== true || project.state === 'unavailable') return null;
  if (project.controls.stop === true) return 'stop';
  if (project.state === 'stopped' && Array.isArray(project.services) && !project.services.some(service => service?.managed)) return 'start';
  return null;
}

export function openProjectsHub(config) {
  if (config === null) return null;
  const { port, projects } = config;
  if (!Number.isInteger(port) || port < 1024 || port > 65535
    || !projects || typeof projects !== 'object' || Array.isArray(projects)) {
    throw new Error('projects-hub.json needs a loopback port and a map of Codash IDs to Projects Hub IDs.');
  }
  const ids = new Map(Object.entries(projects));
  const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/;
  if ([...ids].some(([id, hubId]) => !uuid.test(id) || typeof hubId !== 'string' || !/^[a-z0-9-]+$/.test(hubId))) {
    throw new Error('projects-hub.json contains an invalid project ID.');
  }
  const origin = `http://127.0.0.1:${port}`;

  async function status() {
    try {
      const response = await fetch(`${origin}/api/status/local`, {
        signal: AbortSignal.timeout(4000), redirect: 'error',
      });
      if (!response.ok) {
        await response.body?.cancel();
        return null;
      }
      const { projects } = await response.json();
      return new Map(projects.map(project => [project.id, project]));
    } catch {
      return null;
    }
  }

  async function control(id, action) {
    try {
      const response = await fetch(`${origin}/api/projects/${id}/${action}`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
        signal: AbortSignal.timeout(30_000), redirect: 'error',
      });
      if (!response.ok) {
        await response.body?.cancel();
        return false;
      }
      return (await response.json())?.ok === true;
    } catch {
      return false;
    }
  }

  return { ids, status, control };
}
