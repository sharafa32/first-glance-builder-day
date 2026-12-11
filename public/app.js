const app = document.querySelector('#app');
const latestKey = 'first-glance-latest-results';
const maxImageBytes = 8_000_000;
const allowedTypes = new Map([
  ['png', 'image/png'], ['jpg', 'image/jpeg'], ['jpeg', 'image/jpeg'], ['webp', 'image/webp'],
]);

function mount(template) {
  app.replaceChildren(document.querySelector('#' + template + '-template').content.cloneNode(true));
}

function showError(element, message) {
  element.textContent = message;
  element.hidden = !message;
}

async function api(path, options) {
  const response = await fetch(path, options);
  const body = await response.json();
  if (!response.ok) {
    const error = new Error(body.error || 'The request could not be completed.');
    error.status = response.status;
    throw error;
  }
  return body;
}

function errorMessage(error, fallback) {
  return error.status ? error.message : fallback;
}

function saveLatest(path) {
  try {
    localStorage.setItem(latestKey, path);
  } catch {
    // A browser can block local storage. The results link still works.
  }
}

function drawOceanTiles(canvas) {
  const context = canvas?.getContext('2d');
  if (!context) return;

  const palette = ['#237894', '#368eae', '#4e82bb', '#70c5ce', '#308e8f', '#81b5d6'];
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  let tiles = [];
  let width = 0;
  let height = 0;
  let size = 0;
  let inView = true;
  let frame = null;
  let lastPaint = -Infinity;

  function paint(phase) {
    context.clearRect(0, 0, width, height);
    for (const tile of tiles) {
      const swell = Math.sin(tile.waveOffset - phase);
      const ripple = Math.sin(tile.rippleOffset + phase * .71);
      context.fillStyle = tile.color;
      context.globalAlpha = tile.opacity * (.67 + swell * .22 + ripple * .1);
      context.fillRect(tile.x, tile.y + swell * 2.5 + ripple * 1.15, size, size);
    }
    context.globalAlpha = 1;
  }

  function resize() {
    ({ width, height } = canvas.getBoundingClientRect());
    if (!width || !height) return;

    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    context.setTransform(ratio, 0, 0, ratio, 0, 0);

    const compact = width < 700;
    const pitch = compact ? 11 : 15;
    size = compact ? 7 : 10;
    const columns = Math.floor(width / pitch);
    const rows = Math.floor(height / pitch);
    tiles = [];

    for (let row = 0; row < rows; row += 1) {
      for (let column = 0; column < columns; column += 1) {
        const x = column * pitch + (width - columns * pitch) / 2;
        const y = row * pitch + (height - rows * pitch) / 2;
        const across = x / width;
        const down = y / height;
        const crest = .27 + Math.sin(across * 4.8 - .9) * .13;
        const band = Math.max(0, 1 - Math.abs(down - crest) / .64);
        const edges = Math.min(1, down / .12, (1 - down) / .15, (1 - across) / .08);
        const spread = Math.max(0, Math.min(1, (across - .17) / .69));
        // The strongest colors sit above and to the right of the hero text.
        const ceiling = compact ? .33 : .33 + Math.max(0, 1 - down / .45) * .6;
        const opacity = Math.min(ceiling, spread * band * edges * .91);
        if (opacity < .055) continue;
        tiles.push({
          x, y, opacity,
          color: palette[(column * 13 + row * 7 + (row * column) % 11) % palette.length],
          waveOffset: x * .022 + y * .019,
          rippleOffset: x * .011 - y * .032,
        });
      }
    }
    paint(reducedMotion.matches || !Number.isFinite(lastPaint) ? 0 : lastPaint / 1450);
  }

  function animate(now) {
    if (now - lastPaint >= 40) {
      paint(now / 1450);
      lastPaint = now;
    }
    frame = requestAnimationFrame(animate);
  }

  function updateMotion() {
    if (!reducedMotion.matches && !document.hidden && inView) {
      if (frame === null) frame = requestAnimationFrame(animate);
      return;
    }
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
    if (reducedMotion.matches) paint(0);
  }

  resize();
  new ResizeObserver(resize).observe(canvas);
  new IntersectionObserver(([entry]) => {
    inView = entry.isIntersecting;
    updateMotion();
  }).observe(canvas);
  reducedMotion.addEventListener('change', updateMotion);
  document.addEventListener('visibilitychange', updateMotion);
  updateMotion();
}

function showHome() {
  mount('home');
  drawOceanTiles(app.querySelector('.ocean-tiles'));

  const form = document.querySelector('#upload-form');
  const input = document.querySelector('#image-input');
  const dropZone = document.querySelector('#drop-zone');
  const dropEmpty = document.querySelector('#drop-empty');
  const selected = document.querySelector('#file-selected');
  const preview = document.querySelector('#image-preview');
  const name = document.querySelector('#file-name');
  const size = document.querySelector('#file-size');
  const create = document.querySelector('#create-test');
  const createLabel = document.querySelector('#create-label');
  const chooseSample = document.querySelector('#use-sample');
  const error = document.querySelector('#upload-error');
  let selectedFile = null;
  let selectedUrl = null;
  let selection = 0;
  let checking = false;
  let creating = false;

  try {
    const previous = localStorage.getItem(latestKey);
    if (/^\/results\/[a-f0-9-]{36}#key=[A-Za-z0-9_-]{32}$/.test(previous || '')) {
      const latest = document.querySelector('#latest-results');
      latest.href = previous;
      latest.hidden = false;
    }
  } catch {
    // The upload form works without local storage.
  }

  async function chooseFile(file) {
    if (!file || creating) return;
    const current = ++selection;
    const mime = [...allowedTypes.values()].includes(file.type)
      ? file.type
      : allowedTypes.get(file.name.split('.').pop().toLowerCase());
    showError(error, '');
    if (!mime || !file.size || file.size > maxImageBytes) {
      checking = false;
      create.disabled = false;
      showError(error, file.size > maxImageBytes
        ? 'Choose an image up to 8 MB.'
        : 'Choose a PNG, JPG, or WebP screenshot.');
      return;
    }

    const normalized = mime === file.type ? file : new File([file], file.name, { type: mime });
    const url = URL.createObjectURL(normalized);
    const image = new Image();
    image.src = url;
    checking = true;
    create.disabled = true;
    try {
      await image.decode();
      if (current !== selection || creating) {
        URL.revokeObjectURL(url);
        return;
      }
      if (selectedUrl) URL.revokeObjectURL(selectedUrl);
      selectedFile = normalized;
      selectedUrl = url;
      preview.src = url;
      name.textContent = file.name;
      size.textContent = image.naturalWidth + ' × ' + image.naturalHeight + ' px';
      dropEmpty.hidden = true;
      selected.hidden = false;
    } catch {
      URL.revokeObjectURL(url);
      if (current === selection) showError(error, 'This image could not be opened. Try a different screenshot.');
    } finally {
      if (current === selection) {
        checking = false;
        create.disabled = false;
      }
    }
  }

  function chooseFromDevice() {
    if (!creating) input.click();
  }

  document.querySelector('#browse-files').addEventListener('click', chooseFromDevice);
  document.querySelector('#change-file').addEventListener('click', chooseFromDevice);
  input.addEventListener('change', () => {
    chooseFile(input.files[0]);
    input.value = '';
  });

  dropZone.addEventListener('dragover', event => {
    event.preventDefault();
    dropZone.classList.add('is-dragging');
  });
  dropZone.addEventListener('dragleave', event => {
    if (!dropZone.contains(event.relatedTarget)) dropZone.classList.remove('is-dragging');
  });
  dropZone.addEventListener('drop', event => {
    event.preventDefault();
    dropZone.classList.remove('is-dragging');
    if (event.dataTransfer.files.length > 1) {
      showError(error, 'Choose one screenshot for this test.');
      return;
    }
    chooseFile(event.dataTransfer.files[0]);
  });

  chooseSample.addEventListener('click', async () => {
    if (creating) return;
    const beforeFetch = selection;
    chooseSample.disabled = true;
    try {
      const response = await fetch('/sample-homepage.png');
      if (!response.ok) throw new Error();
      const blob = await response.blob();
      if (beforeFetch === selection) {
        await chooseFile(new File([blob], 'daymark-homepage.png', { type: 'image/png' }));
        if (selectedFile?.name === 'daymark-homepage.png') create.focus();
      }
    } catch {
      showError(error, 'The sample screenshot could not load. Try again.');
    } finally {
      chooseSample.disabled = false;
    }
  });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (checking || creating) return;
    if (!selectedFile) return chooseFromDevice();
    create.disabled = true;
    creating = true;
    createLabel.textContent = 'Creating test…';
    showError(error, '');
    try {
      const test = await api('/api/tests', {
        method: 'POST',
        headers: { 'Content-Type': selectedFile.type },
        body: selectedFile,
      });
      saveLatest(test.resultsPath);
      window.location.assign(test.resultsPath);
    } catch (failure) {
      showError(error, errorMessage(failure, 'The test could not be created. Try again.'));
      createLabel.textContent = 'Create test';
      create.disabled = false;
      creating = false;
    }
  });
}

function showParticipant(id) {
  mount('participant');
  document.title = 'Take the test · First Glance';
  const endpoint = '/api/tests/' + id;
  const stages = [...document.querySelectorAll('[data-stage]')];
  const start = document.querySelector('#start-test');
  const startLabel = document.querySelector('#start-label');
  const startError = document.querySelector('#start-error');
  const frame = document.querySelector('#test-frame');
  const progress = document.querySelector('#time-progress');
  const timeLabel = document.querySelector('#time-label');
  const answerForm = document.querySelector('#answer-form');
  const answerInput = document.querySelector('#answer-text');
  const useCaseInput = document.querySelector('#use-case-text');
  const clearChoice = document.querySelector('#clear-choice');
  const answerError = document.querySelector('#answer-error');
  const submit = document.querySelector('#submit-answer');
  const submitLabel = document.querySelector('#submit-label');
  let token = null;
  let deadline = null;
  let frameRequest;
  let timeout;

  function showStage(name) {
    for (const stage of stages) stage.hidden = stage.dataset.stage !== name;
    document.body.classList.toggle('is-viewing', name === 'viewing');
    window.scrollTo(0, 0);
  }

  function finishViewing() {
    if (deadline === null) return;
    const remaining = deadline - performance.now();
    if (remaining > 0) {
      timeout = setTimeout(finishViewing, remaining);
      return;
    }

    deadline = null;
    clearTimeout(timeout);
    cancelAnimationFrame(frameRequest);
    frame.replaceChildren();
    showStage('answer');
    document.querySelector('#answer-title').focus({ preventScroll: true });
  }

  function tick(now) {
    if (deadline === null) return;
    const remaining = deadline - now;
    if (remaining <= 0) return finishViewing();
    progress.value = remaining / 1000;
    timeLabel.textContent = Math.ceil(remaining / 1000) + 's';
    frameRequest = requestAnimationFrame(tick);
  }

  document.addEventListener('visibilitychange', () => {
    if (deadline !== null && performance.now() >= deadline) finishViewing();
  });

  start.addEventListener('click', async () => {
    start.disabled = true;
    startLabel.textContent = 'Loading screenshot…';
    showError(startError, '');
    try {
      const image = new Image();
      image.alt = 'Homepage screenshot for this test';
      image.src = endpoint + '/screenshot';
      await image.decode();
      const attempt = await api(endpoint + '/start', { method: 'POST' });
      token = attempt.token;
      progress.max = attempt.durationMs / 1000;
      progress.value = progress.max;
      timeLabel.textContent = Math.ceil(progress.max) + 's';

      requestAnimationFrame(() => {
        frame.replaceChildren(image);
        showStage('viewing');
        deadline = performance.now() + attempt.durationMs;
        timeout = setTimeout(finishViewing, attempt.durationMs);
        frameRequest = requestAnimationFrame(tick);
      });
    } catch (error) {
      showError(startError, errorMessage(error, 'The screenshot could not load. Try again.'));
      startLabel.textContent = 'Start test';
      start.disabled = false;
    }
  });

  function selectedChoice() {
    return answerForm.querySelector('input[name="would-use"]:checked');
  }

  answerForm.addEventListener('change', () => {
    clearChoice.hidden = !selectedChoice();
  });

  clearChoice.addEventListener('click', () => {
    const selection = selectedChoice();
    if (!selection) return;
    selection.checked = false;
    selection.focus();
    clearChoice.hidden = true;
  });

  answerForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (submit.disabled) return;
    const answer = answerInput.value.trim();
    if (!answer) {
      showError(answerError, 'Write a short answer to continue.');
      answerInput.focus();
      return;
    }
    submit.disabled = true;
    submitLabel.textContent = 'Sending…';
    showError(answerError, '');
    try {
      await api(endpoint + '/responses', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token,
          answer,
          would_use: selectedChoice()?.value ?? null,
          use_case: useCaseInput.value.trim(),
        }),
      });
      showStage('done');
      document.querySelector('#done-title').focus({ preventScroll: true });
    } catch (error) {
      showError(answerError, errorMessage(error, 'Your answer could not be sent. Try again.'));
      submit.disabled = false;
      submitLabel.textContent = 'Send answer';
    }
  });

  api(endpoint).then(meta => {
    if (meta.sample) {
      document.querySelector('#participant-type').textContent = 'Sample · 5-second test';
      document.querySelector('#done-copy').textContent = 'You’ve completed the sample. Create a test to collect your own responses.';
    }
    startLabel.textContent = 'Start test';
    start.disabled = false;
  }).catch(error => {
    showError(startError, errorMessage(error, 'This test could not load. Try refreshing this page.'));
    start.hidden = true;
  });
}

function showResults(id) {
  mount('results');
  document.title = 'Private results · First Glance';
  const endpoint = '/api/tests/' + id + '/results';
  const key = new URLSearchParams(window.location.hash.slice(1)).get('key');
  const participantUrl = new URL('/test/' + id, window.location.origin);
  const participantLink = document.querySelector('#participant-link');
  const copyStatus = document.querySelector('#copy-status');
  const grid = document.querySelector('#results-grid');
  const problem = document.querySelector('#results-problem');
  const problemCopy = document.querySelector('#results-problem-copy');
  const responseList = document.querySelector('#response-list');
  const responseEmpty = document.querySelector('#response-empty');
  const responseCount = document.querySelector('#response-count');
  const responseError = document.querySelector('#response-error');
  const useTally = document.querySelector('#use-tally');
  const useLabels = new Map([['yes', 'Yes'], ['maybe', 'Maybe'], ['no', 'No']]);
  const formatter = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  let polling = false;
  let current = '';

  function renderAnswers(responses) {
    const signature = responses.map(response => response.id).join(',');
    if (current === signature) return;
    current = signature;
    responseCount.textContent = responses.length;
    responseCount.setAttribute('aria-label', responses.length + (responses.length === 1 ? ' response' : ' responses'));
    responseEmpty.hidden = Boolean(responses.length);
    useTally.hidden = !responses.length;

    const counts = { yes: 0, maybe: 0, no: 0 };
    const items = document.createDocumentFragment();
    for (const response of responses) {
      const item = document.createElement('li');
      const answer = document.createElement('blockquote');
      const time = document.createElement('time');
      answer.textContent = response.answer;
      time.dateTime = response.created_at;
      time.textContent = formatter.format(new Date(response.created_at));

      const choice = useLabels.get(response.would_use);
      if (choice) counts[response.would_use] += 1;
      const details = document.createElement('dl');
      details.className = 'response-details';
      for (const [question, value] of [
        ['Would you use this?', choice],
        ['How would you use it?', response.use_case],
      ]) {
        const pair = document.createElement('div');
        const term = document.createElement('dt');
        const description = document.createElement('dd');
        term.textContent = question;
        description.textContent = value || 'Unanswered';
        pair.append(term, description);
        details.append(pair);
      }

      item.append(answer, details, time);
      items.append(item);
    }
    for (const total of useTally.querySelectorAll('[data-choice]')) {
      total.textContent = counts[total.dataset.choice];
    }
    responseList.replaceChildren(items);
  }

  async function refresh() {
    if (polling || (document.hidden && !grid.hidden)) return;
    polling = true;
    try {
      const data = await api(endpoint, { headers: { Authorization: 'Bearer ' + key } });
      renderAnswers(data.responses);
      showError(responseError, '');
      problem.hidden = true;
      grid.hidden = false;
    } catch (error) {
      const message = errorMessage(error, 'Your results could not be loaded. Try refreshing this page.');
      if (grid.hidden || error.status === 403 || error.status === 404) {
        showError(problemCopy, message);
        problem.hidden = false;
        grid.hidden = true;
      } else {
        showError(responseError, message);
      }
    } finally {
      polling = false;
    }
  }

  if (!/^[A-Za-z0-9_-]{32}$/.test(key || '')) {
    showError(problemCopy, 'Open the private results link to view responses.');
    problem.hidden = false;
    return;
  }

  async function copy(text, success, fallbackInput) {
    try {
      await navigator.clipboard.writeText(text);
      copyStatus.textContent = success;
    } catch {
      if (fallbackInput) {
        fallbackInput.focus();
        fallbackInput.select();
        copyStatus.textContent = 'The link is selected. Copy it from the text field.';
      } else {
        copyStatus.textContent = 'Copy the private results link from the address bar.';
      }
    }
  }

  participantLink.value = participantUrl.href;
  document.querySelector('#preview-test').href = participantUrl.href;
  if (['127.0.0.1', 'localhost', '[::1]'].includes(window.location.hostname)) {
    document.querySelector('#local-note').hidden = false;
  }
  document.querySelector('#copy-participant').addEventListener('click', () => {
    copy(participantUrl.href, 'Participant link copied.', participantLink);
  });
  document.querySelector('#copy-results').addEventListener('click', () => {
    copy(window.location.href, 'Private results link copied.');
  });

  refresh();
  setInterval(refresh, 6500);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) refresh();
  });
}

const [, route, id] = window.location.pathname.split('/');
if (route === 'test') {
  document.querySelector('#header-sample').hidden = true;
  showParticipant(id);
} else if (route === 'results') {
  document.querySelector('#header-sample').hidden = true;
  showResults(id);
} else {
  showHome();
}
