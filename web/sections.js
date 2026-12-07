const byId = id => document.getElementById(id);

export function setSectionOptions(select, sections, selected = '') {
  select.replaceChildren(new Option('Unsectioned', ''), ...sections.map(section => new Option(section.name, section.id)));
  select.value = sections.some(section => section.id === selected) ? selected : '';
  select.closest('label').hidden = !sections.length;
}

export function sectionsSettings(request, onChange) {
  const settings = byId('settings-dialog');
  const form = byId('section-form');
  const list = byId('settings-sections');
  const add = byId('add-section');
  const opener = byId('settings-button');
  const confirm = byId('delete-section-dialog');
  const deleteForm = byId('delete-section-form');
  const tabList = settings.querySelector('[role="tablist"]');
  const tabs = [...tabList.querySelectorAll('[role="tab"]')];
  let sections = [];
  let editing;
  let deleting;
  let pending = false;
  let returnFocus = opener;

  function displayError(id, message = '') {
    const notice = byId(id);
    notice.textContent = message;
    notice.hidden = !message;
  }

  function focusAction(id, action) {
    const row = [...list.children].find(item => item.dataset.sectionId === id);
    const button = row?.querySelector(`button[data-action="${action}"]:not(:disabled)`)
      ?? row?.querySelector('button[data-action="edit"]:not(:disabled)');
    (button || add).focus();
  }

  function button(text, action, label, activate, { disabled = false, className = '' } = {}) {
    const node = document.createElement('button');
    node.type = 'button';
    node.className = `button quiet ${className}`;
    node.dataset.action = action;
    node.textContent = text;
    node.setAttribute('aria-label', label);
    node.title = label;
    node.disabled = pending || disabled;
    node.addEventListener('click', activate);
    return node;
  }

  function draw() {
    const focused = document.activeElement;
    const current = focused?.closest('.section-settings-row')?.dataset.sectionId;
    list.replaceChildren(...sections.map((section, index) => {
      const row = document.createElement('li');
      row.className = 'section-settings-row';
      row.dataset.sectionId = section.id;
      const name = document.createElement('span');
      name.className = 'section-settings-name';
      name.textContent = section.name;
      const actions = document.createElement('div');
      actions.className = 'section-setting-actions';
      actions.append(
        button('↑', 'up', `Move ${section.name} up`, () => move(section, -1), { disabled: index === 0, className: 'section-direction' }),
        button('↓', 'down', `Move ${section.name} down`, () => move(section, 1), { disabled: index === sections.length - 1, className: 'section-direction' }),
        button('Edit', 'edit', `Edit ${section.name} section`, () => openForm(section)),
        button('Delete', 'delete', `Delete ${section.name} section`, () => confirmDelete(section), { className: 'section-erase' }),
      );
      row.append(name, actions);
      return row;
    }));
    byId('no-sections').hidden = Boolean(sections.length);
    if (current && !pending) focusAction(current, focused.dataset.action);
  }

  function update(next) {
    if (JSON.stringify(sections) === JSON.stringify(next)) return;
    sections = next;
    draw();
  }

  function openForm(section) {
    displayError('sections-error');
    editing = section?.id;
    form.elements.name.value = section?.name ?? '';
    form.hidden = false;
    form.elements.name.focus();
  }

  function closeForm() {
    form.hidden = true;
    editing = undefined;
  }

  function setPending(value) {
    pending = value;
    add.disabled = value;
    byId('settings-close').disabled = value;
    for (const node of [...form.elements, ...deleteForm.elements]) node.disabled = value;
    draw();
  }

  async function mutate(method, path, body, errorId = 'sections-error') {
    if (pending) return;
    setPending(true);
    displayError(errorId);
    try {
      const result = await request(`/api/sections${path}`, {
        method,
        ...(body && { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
      });
      update(result.sections);
      onChange(result.sections);
      return result;
    } catch (error) {
      displayError(errorId, error.message);
    } finally {
      setPending(false);
    }
  }

  async function move(section, by) {
    const ids = sections.map(item => item.id);
    const index = ids.indexOf(section.id);
    const target = index + by;
    if (index < 0 || target < 0 || target >= ids.length) return;
    [ids[index], ids[target]] = [ids[target], ids[index]];
    await mutate('PUT', '/order', { ids });
    focusAction(section.id, by < 0 ? 'up' : 'down');
  }

  function confirmDelete(section) {
    deleting = section.id;
    displayError('delete-section-error');
    byId('delete-section-description').textContent = `Delete ${section.name}? Its projects will move to Unsectioned.`;
    confirm.showModal();
  }

  function selectTab(active) {
    for (const tab of tabs) {
      const selected = tab === active;
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
      byId(tab.getAttribute('aria-controls')).hidden = !selected;
    }
  }

  tabs.forEach(tab => tab.addEventListener('click', () => selectTab(tab)));
  tabList.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    const current = tabs.indexOf(event.target);
    if (current < 0) return;
    event.preventDefault();
    const direction = event.key === 'ArrowRight' ? 1 : -1;
    const next = event.key === 'Home' ? tabs[0] : event.key === 'End' ? tabs.at(-1)
      : tabs[(current + direction + tabs.length) % tabs.length];
    selectTab(next);
    next.focus();
  });

  function openSettings(trigger = opener) {
    returnFocus = trigger;
    displayError('sections-error');
    settings.showModal();
  }

  opener.addEventListener('click', () => openSettings());
  byId('settings-close').addEventListener('click', () => settings.close());
  settings.addEventListener('close', () => {
    closeForm();
    returnFocus.focus();
  });
  add.addEventListener('click', () => openForm());
  byId('cancel-section-edit').addEventListener('click', () => {
    const id = editing;
    closeForm();
    focusAction(id, 'edit');
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const id = editing;
    const result = await mutate(id ? 'PUT' : 'POST', id ? `/${id}` : '', { name: form.elements.name.value });
    if (result) {
      closeForm();
      focusAction(id ?? result.section.id, 'edit');
    } else {
      form.elements.name.focus();
    }
  });
  byId('delete-section-cancel').addEventListener('click', () => confirm.close());
  confirm.addEventListener('close', () => {
    focusAction(deleting, 'delete');
    deleting = undefined;
  });
  deleteForm.addEventListener('submit', async event => {
    event.preventDefault();
    const result = await mutate('DELETE', `/${deleting}`, undefined, 'delete-section-error');
    if (result) {
      if (editing === deleting) closeForm();
      confirm.close();
    }
  });
  for (const dialog of [settings, confirm]) {
    dialog.addEventListener('cancel', event => { if (pending) event.preventDefault(); });
  }

  return {
    update,
    openSection(trigger) {
      selectTab(byId('sections-tab'));
      openSettings(trigger);
      openForm();
    },
  };
}
