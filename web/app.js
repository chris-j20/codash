import { repositoryPicker } from './repository-picker.js';
import { repositoryBatch } from './repository-batch.js';
import { sectionsSettings, setSectionOptions } from './sections.js';

const byId = id => document.getElementById(id);
const form = byId('project-form');
const editor = byId('editor');
const deleteDialog = byId('delete-dialog');
const menu = byId('project-menu');
const listMenuButton = byId('list-menu-button');
const listMenu = byId('list-menu');
const addProjectItem = byId('add-project-item');
const addSectionItem = byId('add-section-item');
const archiveToggle = byId('archive-toggle');
const refreshItem = byId('refresh');
const projectsList = byId('projects');
const collapsedSectionsKey = 'codash:collapsed-sections';
const collapsedSections = readCollapsedSections();
const reorderToggle = byId('reorder-toggle');
const reorderDone = byId('reorder-done');
const archiveBack = byId('archive-back');
const repository = repositoryPicker(form, request, {
  hasRepository: reference => [...projects, ...archivedProjects].some(({ repository }) =>
    repository?.root === reference.root && repository.path === reference.path),
  reviewFolders: references => {
    form.hidden = true;
    byId('editor-title').textContent = 'Add repositories';
    setSectionOptions(byId('batch-section'), sections);
    batch.open(references);
  },
});
const batch = repositoryBatch(request, async count => {
  if (loading) await loading;
  await refresh();
  announce(`Added ${count} ${count === 1 ? 'project' : 'projects'}.`);
  editor.close();
});
const settings = sectionsSettings(request, async updated => {
  registryVersion++;
  sections = updated;
  renderDirectory();
  if (loading) await loading;
  refresh();
});
let projects = [];
let archivedProjects = [];
let sections = [];
let showingArchive = false;
let checked = false;
let knownAgents = [];
let editing = null;
let editorReturnFocus;
let deleting;
let deletingProject = false;
let menuSelection;
let rowsPending = false;
let loading = null;
let noticeIsConnectionError = false;
let busyAction = null;
let savingProject = false;
let savingOrder = false;
let registryVersion = 0;
let drag;
let reordering = false;

function readCollapsedSections() {
  try {
    const saved = JSON.parse(localStorage.getItem(collapsedSectionsKey));
    if (Array.isArray(saved)) return new Set(saved.filter(id => typeof id === 'string'));
  } catch {}
  return new Set();
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function link(url, label, className, key, ariaLabel) {
  const anchor = element('a', className, label);
  anchor.href = url;
  anchor.target = '_blank';
  anchor.rel = 'noopener noreferrer';
  anchor.dataset.key = key;
  if (ariaLabel) anchor.setAttribute('aria-label', ariaLabel);
  return anchor;
}

function controlLabel(project) {
  if (project.control === 'start') return 'Start';
  if (project.control === 'stop') return 'Stop';
  return 'Start or stop';
}

function controlTitle(project) {
  if (project.control) return `${controlLabel(project)} ${project.name}`;
  if (project.controlNote) return project.controlNote;
  return project.launchAgent || project.repository?.script
    ? 'Service control is currently unavailable'
    : 'Choose a repository script or LaunchAgent in Edit to control this project';
}

function extraLinks(project) {
  const saved = project?.extraUrls ?? [];
  return project?.otherUrl ? [{ name: 'Other', url: project.otherUrl }, ...saved] : saved;
}

function projectRoutes(project) {
  return [
    project.tailnetUrl && { name: 'Tailnet', url: project.tailnetUrl },
    project.localUrl && { name: 'Local', url: project.localUrl },
    ...extraLinks(project),
  ].filter(Boolean);
}

function row(project) {
  const node = element('li', 'row');
  node.dataset.projectId = project.id;
  const icon = element('span', 'project-icon');
  icon.setAttribute('aria-hidden', 'true');
  icon.append(element('span', 'initial', Array.from(project.name)[0].toLocaleUpperCase()));
  if (project.faviconPath) {
    const image = element('img', '');
    image.alt = '';
    image.loading = 'lazy';
    image.draggable = false;
    image.addEventListener('load', () => icon.classList.add('loaded'));
    image.src = project.faviconPath;
    icon.append(image);
  }
  if (!project.archived) {
    const grip = element('button', 'grip');
    grip.type = 'button';
    grip.dataset.key = `${project.id}-grip`;
    grip.setAttribute('aria-label', `Reorder ${project.name}`);
    grip.setAttribute('aria-keyshortcuts', 'ArrowUp ArrowDown');
    grip.title = 'Drag to reorder, or use the Up and Down arrow keys';
    grip.addEventListener('pointerdown', event => startDrag(event, node));
    grip.addEventListener('keydown', event => {
      if (!['ArrowUp', 'ArrowDown'].includes(event.key)) return;
      event.preventDefault();
      const after = event.key === 'ArrowDown';
      const visibleRows = [...projectsList.querySelectorAll('.project-rows:not([hidden]) .row')];
      const target = visibleRows[visibleRows.indexOf(node) + (after ? 1 : -1)];
      if (target) moveProject(project.id, target.dataset.projectId, after);
    });
    node.append(grip);
  }
  const destinations = projectRoutes(project);
  const title = link(destinations[0].url, undefined, 'project-title', `${project.id}-title`);
  title.append(element('span', 'project-title-text', project.name));
  const heading = element('div', 'project-heading');
  heading.append(title);
  const labels = { healthy: 'Healthy', unhealthy: 'Unhealthy', offline: 'Offline', unknown: 'Unknown', archived: 'Archived' };
  const state = project.archived ? 'archived' : project.health.state;
  const health = element('span', 'health');
  health.dataset.state = state;
  if (!project.archived) {
    const lamp = element('i', 'lamp');
    lamp.setAttribute('aria-hidden', 'true');
    health.append(lamp);
  }
  health.append(element('span', state === 'healthy' ? 'sr-only' : 'health-label', labels[state]));
  if (project.health?.httpStatus) health.title = `${labels[state]} · HTTP ${project.health.httpStatus}`;
  heading.append(health);
  const routes = element('div', 'routes');
  for (const [index, { url, name }] of destinations.entries()) {
    const route = link(url, undefined, index === 0 ? 'link primary-route' : 'link', `${project.id}-route-${index}`, `Open ${project.name} · ${name}`);
    route.title = name;
    const arrow = element('span', 'route-arrow', '↗');
    arrow.setAttribute('aria-hidden', 'true');
    route.append(element('span', 'route-label', name), arrow);
    routes.append(route);
  }
  const content = element('div', 'project-content');
  content.append(heading, routes);
  const more = element('button', 'button quiet more-button', '⋯');
  more.type = 'button';
  more.dataset.key = `${project.id}-menu`;
  more.setAttribute('aria-label', `More actions for ${project.name}`);
  more.setAttribute('aria-haspopup', 'menu');
  more.setAttribute('aria-controls', menu.id);
  more.setAttribute('aria-expanded', 'false');
  more.addEventListener('click', () => openMenu(project, more));
  node.append(icon, content, more);
  return node;
}

function projectGroup(name, projects, sectionId = '') {
  const rows = element('ul', 'project-rows');
  rows.append(...projects.map(row));
  if (!name) return rows;
  const section = element('section', 'project-section');
  section.dataset.sectionId = sectionId;
  section.setAttribute('aria-label', name);
  const title = element('h2', 'section-title');
  const toggle = element('button', 'section-toggle');
  toggle.type = 'button';
  toggle.dataset.key = `section-${sectionId}`;
  rows.id = `section-projects-${sectionId || 'unsectioned'}`;
  rows.hidden = collapsedSections.has(sectionId);
  toggle.setAttribute('aria-controls', rows.id);
  toggle.setAttribute('aria-expanded', String(!rows.hidden));
  toggle.addEventListener('click', () => {
    rows.hidden = !rows.hidden;
    toggle.setAttribute('aria-expanded', String(!rows.hidden));
    if (rows.hidden) collapsedSections.add(sectionId);
    else collapsedSections.delete(sectionId);
    try { localStorage.setItem(collapsedSectionsKey, JSON.stringify([...collapsedSections])); } catch {}
  });
  if (name.toLowerCase() === 'cosuite') {
    const icon = element('img', '');
    icon.src = '/cosuite.svg';
    icon.alt = '';
    toggle.append(icon);
  }
  toggle.append(element('span', 'section-name', name));
  title.append(toggle);
  section.append(title, rows);
  if (!projects.length) rows.append(element('li', 'section-empty', 'No projects in this section.'));
  return section;
}

function renderList() {
  if (drag || menuSelection) {
    rowsPending = true;
    return;
  }
  rowsPending = false;
  const activeKey = document.activeElement?.dataset.key;
  const items = showingArchive ? archivedProjects : projects;
  const grouped = new Map(sections.map(section => [section.id, []]));
  const unsectioned = [];
  for (const project of items) (grouped.get(project.sectionId) ?? unsectioned).push(project);
  const content = [];
  for (const section of sections) {
    const members = grouped.get(section.id);
    if (members.length || !showingArchive) content.push(projectGroup(section.name, members, section.id));
  }
  if (unsectioned.length) content.push(projectGroup(sections.length ? 'Unsectioned' : '', unsectioned));
  projectsList.replaceChildren(...content);
  if (activeKey) projectsList.querySelector(`[data-key="${CSS.escape(activeKey)}"]`)?.focus();
}

function menuItems(popup) {
  return [...popup.querySelectorAll('button:not([hidden]):not(:disabled)')];
}

function positionPopover(popup, trigger) {
  const rect = trigger.getBoundingClientRect();
  const { width, height } = popup.getBoundingClientRect();
  const top = rect.bottom + height + 12 <= innerHeight ? rect.bottom + 4 : rect.top - height - 4;
  popup.style.left = `${Math.max(8, Math.min(rect.right - width, innerWidth - width - 8))}px`;
  popup.style.top = `${Math.max(8, top)}px`;
}

function positionMenus() {
  if (menuSelection) positionPopover(menu, menuSelection.trigger);
  if (listMenu.matches(':popover-open')) positionPopover(listMenu, listMenuButton);
}

function openMenu(project, trigger) {
  if (menuSelection?.trigger === trigger) {
    closeMenu(true);
    return;
  }
  if (menuSelection) menuSelection.trigger.setAttribute('aria-expanded', 'false');
  menuSelection = { id: project.id, trigger };
  trigger.setAttribute('aria-expanded', 'true');
  menu.setAttribute('aria-label', `Actions for ${project.name}`);
  const control = byId('menu-control');
  control.hidden = Boolean(project.archived);
  control.disabled = !project.control || busyAction !== null;
  control.textContent = controlLabel(project);
  control.title = controlTitle(project);
  byId('menu-edit').hidden = Boolean(project.archived);
  byId('menu-archive').hidden = Boolean(project.archived);
  byId('menu-restore').hidden = !project.archived;
  if (!menu.matches(':popover-open')) menu.showPopover();
  positionPopover(menu, trigger);
  menuItems(menu)[0]?.focus();
}

function closeMenu(restoreFocus = false) {
  if (!menuSelection) return;
  const { trigger } = menuSelection;
  menuSelection = undefined;
  trigger.setAttribute('aria-expanded', 'false');
  menu.hidePopover();
  if (restoreFocus) trigger.focus();
  if (rowsPending) renderList();
}

function startDrag(event, row) {
  if (!reordering || !event.isPrimary || event.button !== 0 || drag || savingOrder) return;
  event.currentTarget.setPointerCapture(event.pointerId);
  drag = { pointerId: event.pointerId, row, startY: event.clientY, x: event.clientX, y: event.clientY };
}

function locateDrop() {
  const target = document.elementFromPoint(drag.x, drag.y)?.closest('li.row, .project-section');
  if (drag.target) delete drag.target.dataset.drop;
  drag.target = target && target !== drag.row ? target : null;
  if (drag.target) {
    if (target.dataset.projectId) {
      const bounds = target.getBoundingClientRect();
      drag.after = drag.y > bounds.top + bounds.height / 2;
      target.dataset.drop = drag.after ? 'after' : 'before';
    } else {
      target.dataset.drop = 'section';
    }
  }
}

function dragFrame() {
  if (!drag?.active) return;
  const edge = 50;
  const distance = drag.y < edge ? drag.y - edge : Math.max(0, drag.y - innerHeight + edge);
  if (distance) {
    window.scrollBy(0, Math.sign(distance) * Math.min(Math.ceil(Math.abs(distance) / 4), 20));
    locateDrop();
  }
  drag.frame = requestAnimationFrame(dragFrame);
}

function trackDrag(event) {
  if (event.pointerId !== drag?.pointerId) return;
  drag.x = event.clientX;
  drag.y = event.clientY;
  if (!drag.active && Math.abs(drag.y - drag.startY) >= 5) {
    drag.active = true;
    drag.row.classList.add('dragging');
    drag.frame = requestAnimationFrame(dragFrame);
  }
  if (drag.active) locateDrop();
}

function endDrag(pointerId, drop) {
  if (pointerId !== drag?.pointerId) return;
  const { row, target, after, frame } = drag;
  drag = undefined;
  cancelAnimationFrame(frame);
  row.classList.remove('dragging');
  if (target) delete target.dataset.drop;
  if (drop && target) moveProject(row.dataset.projectId, target.dataset.projectId, after, target.dataset.sectionId);
  if (rowsPending) renderList();
}

async function moveProject(id, targetId, after, groupId) {
  if (!reordering || savingOrder || id === targetId) return;
  const from = projects.findIndex(project => project.id === id);
  if (from < 0) return;
  const previous = projects;
  const next = [...projects];
  const [project] = next.splice(from, 1);
  const target = next.findIndex(item => item.id === targetId);
  const bySection = groupId !== undefined;
  if (!bySection && target < 0) return;
  const sectionId = bySection ? groupId || undefined : next[target].sectionId;
  const to = bySection ? next.length : target + Number(after);
  if (from === to && project.sectionId === sectionId) return;
  next.splice(to, 0, { ...project, sectionId });
  savingOrder = true;
  registryVersion++;
  projects = next;
  renderList();
  try {
    await request('/api/projects/order', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(bySection ? { id, sectionId: groupId } : { id, targetId, after }),
    });
    const destination = sections.find(section => section.id === sectionId)?.name ?? 'Unsectioned';
    byId('reorder-status').textContent = bySection
      ? `Moved ${project.name} to ${destination}.`
      : `${project.name} moved to position ${to + 1} of ${next.length}.`;
  } catch (error) {
    projects = previous;
    renderList();
    announce(error.message, true);
  } finally {
    savingOrder = false;
    if (loading) await loading;
    refresh();
  }
}

function announce(text, error = false) {
  const notice = byId('notice');
  notice.textContent = text;
  notice.hidden = !text;
  notice.dataset.error = error;
}

async function request(path, options) {
  const response = await fetch(path, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Codash could not complete the request.');
  return data;
}

function renderDirectory(updateRows = true) {
  const items = showingArchive ? archivedProjects : projects;
  const total = items.length;
  const showList = total > 0 || (!showingArchive && sections.length > 0);
  byId('archive-heading').hidden = !showingArchive;
  archiveBack.hidden = !showingArchive;
  for (const item of [addProjectItem, addSectionItem, archiveToggle, reorderToggle]) item.hidden = showingArchive;
  reorderToggle.disabled = !total;
  reorderDone.hidden = showingArchive || !reordering;
  byId('empty-title').textContent = showingArchive ? 'No archived projects' : 'No projects yet';
  byId('empty-description').hidden = showingArchive;
  byId('directory').hidden = !showList;
  byId('empty').hidden = showList || (!showingArchive && (!checked || noticeIsConnectionError));
  if (updateRows) renderList();
}

function setReordering(enabled) {
  if (drag) endDrag(drag.pointerId, false);
  reordering = enabled;
  projectsList.classList.toggle('reordering', enabled);
  reorderDone.hidden = !enabled;
  reorderToggle.textContent = enabled ? 'Done reordering' : 'Reorder';
  byId('reorder-status').textContent = enabled
    ? 'Drag a handle or use the Up and Down arrow keys to reorder.'
    : '';
}

function refresh() {
  if (loading || drag || savingOrder) return loading;
  const version = registryVersion;
  loading = (async () => {
    try {
      const data = await request('/api/projects');
      if (drag || savingOrder || version !== registryVersion) return;
      const archive = data.archivedProjects ?? [];
      const nextSections = data.sections ?? [];
      const changedSections = JSON.stringify(sections) !== JSON.stringify(nextSections);
      const updateRows = changedSections || (showingArchive
        ? JSON.stringify(archivedProjects) !== JSON.stringify(archive)
        : JSON.stringify(projects) !== JSON.stringify(data.projects));
      projects = data.projects;
      archivedProjects = archive;
      sections = nextSections;
      settings.update(sections);
      checked = true;
      knownAgents = data.launchAgents;
      if (noticeIsConnectionError) {
        announce('');
        noticeIsConnectionError = false;
      }
      renderDirectory(updateRows);
    } catch {
      if (drag || savingOrder || version !== registryVersion) return;
      projects = projects.map(project => ({ ...project, health: { state: 'unknown' }, control: null }));
      announce('Codash could not check project health. Try Refresh from the three-dot menu.', true);
      noticeIsConnectionError = true;
      renderDirectory();
    } finally {
      loading = null;
    }
  })();
  return loading;
}

function showError(id, message) {
  byId(id).textContent = message;
  byId(id).hidden = !message;
}

function addExtraUrl(name = '', address = '', focus = false) {
  const row = byId('extra-url-template').content.firstElementChild.cloneNode(true);
  const field = row.querySelector('.extra-url-name');
  field.value = name;
  row.querySelector('.extra-url-address').value = address;
  row.querySelector('.remove-url').addEventListener('click', () => {
    row.remove();
    byId('add-url').focus();
  });
  byId('extra-urls').append(row);
  if (focus) field.focus();
}

function openEditor(project, trigger) {
  editing = project?.id ?? null;
  editorReturnFocus = trigger.dataset.key;
  form.reset();
  byId('extra-urls').replaceChildren();
  extraLinks(project).forEach(({ name, url }) => addExtraUrl(name, url));
  showError('form-error', '');
  byId('editor-title').textContent = project ? 'Edit project' : 'Add project';
  const select = form.elements.launchAgent;
  select.replaceChildren(new Option('None', ''), ...knownAgents.map(name => new Option(name, name)));
  byId('agent-field').hidden = !knownAgents.length;
  setSectionOptions(form.elements.sectionId, sections, project?.sectionId);
  for (const field of form.elements) {
    if (field.name && project?.[field.name]) field.value = project[field.name];
  }
  repository.set(project?.repository, !project);
  byId('advanced').open = Boolean(project?.healthUrl || project?.launchAgent);
  editor.showModal();
  form.elements.name.focus();
}

function focusProjectMenu(key) {
  const button = key && projectsList.querySelector(`[data-key="${CSS.escape(key)}"]`);
  (button || listMenuButton).focus();
}

editor.addEventListener('close', () => {
  if (editor.open) return;
  editing = null;
  batch.close();
  form.hidden = false;
  focusProjectMenu(editorReturnFocus);
});

async function submitEditor(method) {
  if (savingProject) return;
  savingProject = true;
  const path = editing ? `/api/projects/${editing}` : '/api/projects';
  const extraUrls = [...byId('extra-urls').children].map(row => ({
    name: row.querySelector('.extra-url-name').value,
    url: row.querySelector('.extra-url-address').value,
  }));
  const body = JSON.stringify({ ...Object.fromEntries(new FormData(form)), repository: repository.value(), extraUrls });
  const buttons = form.querySelectorAll('button');
  buttons.forEach(button => { button.disabled = true; });
  showError('form-error', '');
  try {
    await request(path, { method, body, headers: { 'content-type': 'application/json' } });
    if (loading) await loading;
    await refresh();
    announce('Project saved.');
    editor.close();
  } catch (error) {
    showError('form-error', error.message);
  } finally {
    savingProject = false;
    buttons.forEach(button => { button.disabled = false; });
  }
}

async function changeService(project, action) {
  if (busyAction || !action) return;
  busyAction = project.id;
  renderList();
  try {
    await request(`/api/projects/${project.id}/${action}`, { method: 'POST' });
    if (loading) await loading;
    await refresh();
    announce(`Requested ${action} for ${project.name}. Status follows the health check.`);
  } catch (error) {
    announce(error.message, true);
  } finally {
    busyAction = null;
    renderList();
  }
}

async function changeArchive(project, action) {
  try {
    await request(`/api/projects/${project.id}/${action}`, { method: 'POST' });
    if (loading) await loading;
    await refresh();
    announce(action === 'archive' ? 'Project archived.' : 'Project restored.');
    if (document.activeElement === document.body) listMenuButton.focus();
  } catch (error) {
    announce(error.message, true);
  }
}

function openDelete(project, trigger) {
  deleting = { project, key: trigger.dataset.key };
  byId('delete-description').textContent = `This permanently removes ${project.name} from Codash.`;
  showError('delete-error', '');
  deleteDialog.showModal();
}

deleteDialog.addEventListener('close', () => {
  if (deleteDialog.open) return;
  focusProjectMenu(deleting?.key);
  deleting = undefined;
});

const deleteForm = byId('delete-form');
deleteForm.addEventListener('submit', async event => {
  event.preventDefault();
  if (deletingProject || !deleting) return;
  deletingProject = true;
  const buttons = deleteForm.querySelectorAll('button');
  buttons.forEach(button => { button.disabled = true; });
  showError('delete-error', '');
  try {
    await request(`/api/projects/${deleting.project.id}`, { method: 'DELETE' });
    if (loading) await loading;
    await refresh();
    announce('Project deleted.');
    deleteDialog.close();
  } catch (error) {
    showError('delete-error', error.message);
  } finally {
    deletingProject = false;
    buttons.forEach(button => { button.disabled = false; });
  }
});

menu.addEventListener('click', event => {
  const button = event.target.closest('button');
  if (!button || !menuSelection) return;
  const items = showingArchive ? archivedProjects : projects;
  const project = items.find(item => item.id === menuSelection.id);
  const { trigger } = menuSelection;
  closeMenu(true);
  if (!project) return;
  switch (button.id) {
    case 'menu-control': changeService(project, project.control); break;
    case 'menu-edit': openEditor(project, trigger); break;
    case 'menu-archive': changeArchive(project, 'archive'); break;
    case 'menu-restore': changeArchive(project, 'restore'); break;
    case 'menu-delete': openDelete(project, trigger); break;
  }
});

function handleMenuKeys(event, popup, dismiss) {
  if (event.key === 'Tab') {
    dismiss();
    return;
  }
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  const items = menuItems(popup);
  const index = items.indexOf(document.activeElement);
  const step = event.key === 'ArrowUp' ? -1 : 1;
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
    : (index + step + items.length) % items.length;
  items[next]?.focus();
}

menu.addEventListener('keydown', event => handleMenuKeys(event, menu, () => closeMenu(true)));
listMenuButton.addEventListener('click', event => {
  event.preventDefault();
  closeMenu();
  if (listMenu.matches(':popover-open')) {
    listMenu.hidePopover();
  } else {
    listMenu.showPopover({ source: listMenuButton });
    positionPopover(listMenu, listMenuButton);
    menuItems(listMenu)[0]?.focus();
  }
});
listMenu.addEventListener('toggle', () => {
  listMenuButton.setAttribute('aria-expanded', String(listMenu.matches(':popover-open')));
});
listMenu.addEventListener('keydown', event => handleMenuKeys(event, listMenu, () => {
  listMenu.hidePopover();
  listMenuButton.focus();
}));

document.addEventListener('click', event => {
  if (menuSelection && !menu.contains(event.target) && !menuSelection.trigger.contains(event.target)) closeMenu();
});
window.addEventListener('resize', positionMenus);
window.addEventListener('scroll', positionMenus);

refreshItem.addEventListener('click', async () => {
  listMenu.hidePopover();
  listMenuButton.focus();
  await refresh();
  renderList();
});
addProjectItem.addEventListener('click', () => {
  listMenu.hidePopover();
  openEditor(null, listMenuButton);
});
addSectionItem.addEventListener('click', () => {
  listMenu.hidePopover();
  settings.openSection(listMenuButton);
});
byId('add-url').addEventListener('click', () => addExtraUrl('', '', true));
byId('cancel').addEventListener('click', () => editor.close());
byId('repository-back').addEventListener('click', () => {
  batch.close();
  form.hidden = false;
  byId('editor-title').textContent = 'Add project';
  byId('repository-review').focus();
});
editor.addEventListener('cancel', event => { if (savingProject || batch.isSaving()) event.preventDefault(); });
byId('delete-cancel').addEventListener('click', () => deleteDialog.close());
deleteDialog.addEventListener('cancel', event => { if (deletingProject) event.preventDefault(); });
function showArchive(enabled) {
  setReordering(false);
  showingArchive = enabled;
  renderDirectory();
  (enabled ? archiveBack : listMenuButton).focus();
}

archiveToggle.addEventListener('click', () => {
  listMenu.hidePopover();
  showArchive(true);
});
archiveBack.addEventListener('click', () => showArchive(false));
reorderToggle.addEventListener('click', () => {
  listMenu.hidePopover();
  setReordering(!reordering);
  (reordering ? reorderDone : listMenuButton).focus();
});
reorderDone.addEventListener('click', () => {
  setReordering(false);
  listMenuButton.focus();
});
form.addEventListener('submit', event => {
  event.preventDefault();
  submitEditor(editing ? 'PUT' : 'POST');
});
form.addEventListener('invalid', event => {
  if (byId('advanced').contains(event.target)) byId('advanced').open = true;
}, true);
projectsList.addEventListener('pointermove', trackDrag);
projectsList.addEventListener('pointerup', event => {
  trackDrag(event);
  endDrag(event.pointerId, true);
});
for (const eventName of ['pointercancel', 'lostpointercapture']) {
  projectsList.addEventListener(eventName, event => endDrag(event.pointerId, false));
}
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape') return;
  if (menuSelection) closeMenu(true);
  else if (listMenu.matches(':popover-open')) return;
  else if (drag) endDrag(drag.pointerId, false);
  else if (reordering && !document.querySelector('dialog[open]')) {
    setReordering(false);
    listMenuButton.focus();
  }
});
refresh();
setInterval(() => { if (!document.hidden) refresh(); }, 15_000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
