export function repositoryBatch(request, onSaved) {
  const form = document.getElementById('repository-batch');
  const rows = document.getElementById('repository-batch-rows');
  const template = document.getElementById('repository-batch-row');
  const submit = document.getElementById('repository-add-all');
  const back = document.getElementById('repository-back');
  const error = document.getElementById('batch-error');
  let selection = [];
  let saving = false;
  let generation = 0;

  function showError(message) {
    error.textContent = message;
    error.hidden = !message;
  }

  function projectRow(reference, details) {
    const element = template.content.firstElementChild.cloneNode(true);
    const name = element.querySelector('.batch-name-input');
    const local = element.querySelector('.batch-local');
    const tailnet = element.querySelector('.batch-tailnet');
    const script = element.querySelector('.batch-script');
    const summaryName = element.querySelector('.batch-name');
    const summaryUrl = element.querySelector('.batch-url');
    let suggestion = details.localUrl ?? '';
    name.value = details.name;
    local.value = suggestion;
    script.replaceChildren(new Option('None', ''), ...details.scripts.map(item => new Option(item.name, item.name)));
    script.value = details.suggestedScript ?? '';
    script.disabled = !details.scripts.length;
    element.open = !suggestion;

    function summarize() {
      local.setCustomValidity('');
      summaryName.textContent = name.value.trim() || reference.path;
      const parts = [tailnet.value.trim() || local.value.trim() || 'URL needed'];
      if (script.value) parts.push(`npm run ${script.value}`);
      summaryUrl.textContent = parts.join(' · ');
    }

    element.addEventListener('input', summarize);
    script.addEventListener('change', () => {
      if (!local.value.trim() || local.value === suggestion) {
        suggestion = (script.value ? details.scripts.find(item => item.name === script.value)?.localUrl : details.localUrl) ?? '';
        local.value = suggestion;
      }
      summarize();
    });
    summarize();
    return { element, name, local, tailnet, script, reference };
  }

  async function open(references) {
    const version = ++generation;
    selection = [];
    rows.replaceChildren();
    form.hidden = false;
    rows.textContent = 'Reading repositories…';
    showError('');
    submit.disabled = true;
    submit.textContent = `Add ${references.length} ${references.length === 1 ? 'project' : 'projects'}`;
    back.focus();
    try {
      const details = await Promise.all(references.map(reference =>
        request('/api/repositories/details?' + new URLSearchParams(reference))));
      if (version !== generation) return;
      selection = references.map((reference, index) => projectRow(reference, details[index]));
      rows.replaceChildren(...selection.map(project => project.element));
      submit.disabled = !selection.length;
    } catch (error) {
      if (version !== generation) return;
      rows.replaceChildren();
      showError(error.message);
    }
  }

  function close() {
    generation++;
    form.hidden = true;
  }

  form.addEventListener('invalid', event => {
    const row = event.target.closest('details');
    if (row) row.open = true;
  }, true);

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (saving || !selection.length) return;
    for (const project of selection) {
      if (!project.local.value.trim() && !project.tailnet.value.trim()) {
        project.local.setCustomValidity('Enter a Local or Tailnet URL.');
      }
    }
    if (!form.reportValidity()) return;
    const projects = selection.map(({ name, local, tailnet, script, reference }) => ({
      name: name.value,
      localUrl: local.value,
      tailnetUrl: tailnet.value,
      sectionId: document.getElementById('batch-section').value,
      repository: { ...reference, script: script.value || undefined },
    }));
    saving = true;
    submit.disabled = true;
    back.disabled = true;
    showError('');
    try {
      const result = await request('/api/projects/batch', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ projects }),
      });
      await onSaved(result.projects.length);
    } catch (error) {
      showError(error.message);
    } finally {
      saving = false;
      submit.disabled = false;
      back.disabled = false;
    }
  });

  return { open, close, isSaving: () => saving };
}
