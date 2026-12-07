const byId = id => document.getElementById(id);

export function repositoryPicker(form, request, { hasRepository, reviewFolders }) {
  const panel = byId('repository-picker');
  const browse = byId('browse-repository');
  const script = byId('repository-script');
  const roots = byId('repository-roots');
  const crumbs = byId('repository-crumbs');
  const folders = byId('repository-folders');
  const filter = byId('repository-filter');
  const feedback = byId('repository-feedback');
  const saveDefault = byId('repository-default');
  const use = byId('repository-use');
  const review = byId('repository-review');
  const checked = new Map();
  let selection;
  let current;
  let scripts = [];
  let suggestion = '';
  let suggestedName = '';
  let defaultUrl = '';
  let bulkAllowed = true;
  let navigation = 0;
  let generation = 0;

  function note(message) {
    feedback.textContent = message;
    feedback.hidden = !message;
  }

  function address(reference) {
    return reference ? '/api/repositories?' + new URLSearchParams(reference) : '/api/repositories';
  }

  function nameButton(name, listener) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = name;
    button.addEventListener('click', listener);
    return button;
  }

  function toggle(open) {
    panel.hidden = !open;
    browse.setAttribute('aria-expanded', String(open));
    if (open) load(selection && { root: selection.root, path: selection.path });
    else navigation++;
  }

  function showSelection(reference, details) {
    selection = reference;
    const selected = byId('repository-selection');
    selected.textContent = reference ? (reference.path || details?.name || 'Repository folder') : '';
    selected.hidden = !reference;
    byId('clear-repository').hidden = !reference;
    scripts = details?.scripts ?? [];
    defaultUrl = details?.localUrl ?? '';
    if (reference?.script && !scripts.some(item => item.name === reference.script)) {
      scripts = [{ name: reference.script }, ...scripts];
    }
    script.replaceChildren(new Option('None', ''), ...scripts.map(item => new Option(item.name, item.name)));
    script.value = reference?.script ?? '';
    byId('repository-script-field').hidden = !scripts.length;
  }

  function set(reference, allowBulk = true) {
    const revision = ++generation;
    suggestion = '';
    suggestedName = '';
    bulkAllowed = allowBulk;
    checked.clear();
    current = undefined;
    toggle(false);
    showReview();
    showSelection(reference);
    if (reference) {
      const { root, path } = reference;
      request(address({ root, path })).then(data => {
        if (generation === revision) showSelection(reference, data.details);
      }).catch(() => {});
    }
  }

  function showReview() {
    const count = checked.size;
    review.hidden = !count;
    use.hidden = Boolean(count);
    review.textContent = `Review ${count} ${count === 1 ? 'folder' : 'folders'}`;
  }

  function drawFolders() {
    const query = filter.value.trim().toLowerCase();
    const visible = (current?.folders ?? []).filter(folder => folder.name.toLowerCase().includes(query));
    const rows = visible.map(folder => {
      const { root, path } = current.directory;
      const reference = { root, path: path ? `${path}/${folder.name}` : folder.name };
      const button = nameButton(folder.name, () => load(reference));
      const title = document.createElement('span');
      title.className = 'folder-name';
      title.textContent = folder.name;
      const kind = document.createElement('span');
      kind.className = 'folder-kind';
      kind.textContent = folder.project ? 'Project ›' : '›';
      if (!folder.project) kind.setAttribute('aria-hidden', 'true');
      button.replaceChildren(title, kind);
      const row = document.createElement('li');
      row.className = 'repository-folder';
      if (bulkAllowed) {
        const key = `${root}/${reference.path}`;
        const label = document.createElement('label');
        label.className = 'folder-check';
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.checked = checked.has(key);
        checkbox.disabled = hasRepository(reference);
        checkbox.setAttribute('aria-label', checkbox.disabled ? `${folder.name} is already added` : `Select ${folder.name}`);
        if (checkbox.disabled) {
          kind.removeAttribute('aria-hidden');
          kind.textContent = 'Added ›';
        }
        checkbox.addEventListener('change', () => {
          if (checkbox.checked) checked.set(key, reference);
          else checked.delete(key);
          showReview();
        });
        label.append(checkbox);
        row.append(label);
      }
      row.append(button);
      return row;
    });
    if (current?.directory && !rows.length) {
      const row = document.createElement('li');
      row.className = 'folder-empty';
      row.textContent = query ? 'No matching folders.' : 'No subfolders.';
      rows.push(row);
    }
    folders.replaceChildren(...rows);
    showReview();
  }

  function showLocation() {
    const { directory, defaultDirectory } = current;
    roots.replaceChildren(...current.roots.map(root => new Option(root.name, root.id)));
    byId('repository-roots-field').hidden = current.roots.length < 2;
    filter.hidden = !directory;
    use.disabled = !directory;
    saveDefault.disabled = !directory || (directory.root === defaultDirectory?.root && directory.path === defaultDirectory.path);
    saveDefault.textContent = saveDefault.disabled && directory ? 'Default folder' : 'Set as default';
    crumbs.replaceChildren();
    if (!directory) return;
    const { root, path } = directory;
    roots.value = root;
    const names = [current.roots.find(location => location.id === root)?.name, ...path.split('/').filter(Boolean)];
    names.forEach((name, index) => {
      const target = names.slice(1, index + 1).join('/');
      const button = nameButton(name, () => load({ root, path: target }));
      button.className = 'button quiet';
      if (index === names.length - 1) button.setAttribute('aria-current', 'location');
      if (index) {
        const divider = document.createElement('span');
        divider.setAttribute('aria-hidden', 'true');
        divider.textContent = '›';
        crumbs.append(divider);
      }
      crumbs.append(button);
    });
  }

  async function load(reference) {
    const revision = ++navigation;
    use.disabled = true;
    saveDefault.disabled = true;
    note('Loading folders…');
    try {
      const data = await request(address(reference));
      if (revision !== navigation) return;
      current = data;
      filter.value = '';
      showLocation();
      drawFolders();
      note(data.directory ? '' : 'No repository locations are configured on this Mac.');
    } catch (error) {
      if (revision !== navigation) return;
      note(error.message);
      if (current) showLocation();
    }
  }

  browse.addEventListener('click', () => toggle(panel.hidden));
  roots.addEventListener('change', () => load({ root: roots.value, path: '' }));
  filter.addEventListener('input', drawFolders);
  byId('clear-repository').addEventListener('click', () => set(undefined, bulkAllowed));
  review.addEventListener('click', () => reviewFolders([...checked.values()]));
  saveDefault.addEventListener('click', async () => {
    const revision = navigation;
    saveDefault.disabled = true;
    try {
      const saved = await request('/api/repositories/default', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(current.directory),
      });
      if (revision === navigation) {
        current.defaultDirectory = saved;
        note('Default folder saved.');
      }
    } catch (error) {
      if (revision === navigation) note(error.message);
    } finally {
      if (revision === navigation) showLocation();
    }
  });
  use.addEventListener('click', () => {
    const { directory, details } = current;
    const same = selection?.root === directory.root && selection.path === directory.path;
    generation++;
    showSelection(same ? selection : directory, details);
    if (!form.elements.name.value.trim() || form.elements.name.value === suggestedName) {
      suggestedName = details.name;
      form.elements.name.value = suggestedName;
    }
    if (!form.elements.localUrl.value.trim() || form.elements.localUrl.value === suggestion) {
      suggestion = scripts.find(item => item.name === script.value)?.localUrl ?? defaultUrl;
      form.elements.localUrl.value = suggestion;
    }
    toggle(false);
    form.elements.name.focus();
  });
  script.addEventListener('change', () => {
    if (script.value) form.elements.launchAgent.value = '';
    const local = form.elements.localUrl;
    const next = (script.value ? scripts.find(item => item.name === script.value)?.localUrl : defaultUrl) ?? '';
    if (!local.value || local.value === suggestion) {
      local.value = next;
      suggestion = next;
    }
  });
  form.elements.launchAgent.addEventListener('change', () => {
    if (form.elements.launchAgent.value) script.value = '';
  });

  return { set, value: () => selection && { root: selection.root, path: selection.path, script: script.value || undefined } };
}
