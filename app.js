(() => {
  'use strict';

  const STORAGE_KEY = 'athle-competition-v1';
  const SYNC_KEY = 'athle-competition-sync-v1';
  const SYNC_ENDPOINT = '/api/sync';
  const CATEGORY_LABELS = { EA: 'Éveil athlétique', PO: 'Poussin', BE: 'Benjamin', MI: 'Minime', CA: 'Cadet', JU: 'Junior', ES: 'Espoir', SE: 'Senior', MA: 'Master' };
  const TYPE_LABELS = { Salle: 'Salle', Piste: 'Piste', Cross: 'Cross' };
  const ROUND_OPTIONS = ['Résultat', 'Série', 'Demi-finale', 'Finale', 'Finale B', 'Qualification'];

  const app = document.querySelector('#app');
  const pageTitle = document.querySelector('#page-title');
  const modal = document.querySelector('#modal');
  const modalFrame = document.querySelector('#modal-frame');
  const modalTitle = document.querySelector('#modal-title');
  const modalEyebrow = document.querySelector('#modal-eyebrow');
  const modalBody = document.querySelector('#modal-body');
  const toastEl = document.querySelector('#toast');
  const importFile = document.querySelector('#import-file');
  const bulkImportFile = document.querySelector('#bulk-import-file');
  const installButton = document.querySelector('#install-button');

  let pointsData = null;
  let deferredInstallPrompt = null;
  let route = 'dashboard';
  let activeCompetitionId = null;
  let competitionTab = 'prepare';
  let exportCompetitionId = null;
  let athleteSearch = '';
  let athleteCategoryFilter = 'ALL';
  let pendingCompetitionDraft = null;
  let syncConfig = loadSyncConfig();
  let syncTimer = null;
  let syncBusy = false;
  let syncConflict = null;
  let localChangeCounter = 0;
  let pendingBulkImportMode = 'merge';

  let state = loadState();

  function blankState() {
    return { version: 2, athletes: [], competitions: [], customEvents: [], clubName: '' };
  }

  function loadState() {
    try {
      const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY));
      if (parsed && Array.isArray(parsed.athletes) && Array.isArray(parsed.competitions)) {
        return { ...blankState(), ...parsed, customEvents: parsed.customEvents || [] };
      }
    } catch (error) {
      console.warn('Données locales illisibles', error);
    }
    return blankState();
  }

  function loadSyncConfig() {
    try {
      const parsed = JSON.parse(localStorage.getItem(SYNC_KEY));
      if (parsed?.clubCode && parsed?.accessCode) return { status: 'idle', pending: false, revision: 0, ...parsed };
    } catch (error) {
      console.warn('Configuration de synchronisation illisible', error);
    }
    return null;
  }

  function saveSyncConfig() {
    if (syncConfig) localStorage.setItem(SYNC_KEY, JSON.stringify(syncConfig));
    else localStorage.removeItem(SYNC_KEY);
  }

  function saveState({ remote = false } = {}) {
    state.version = 2;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    if (syncConfig && !remote) {
      localChangeCounter++;
      syncConfig.pending = true;
      syncConfig.status = navigator.onLine ? 'pending' : 'offline';
      saveSyncConfig();
      scheduleCloudSave();
    }
  }

  function uid(prefix = 'id') {
    if (crypto.randomUUID) return `${prefix}-${crypto.randomUUID()}`;
    return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  }

  function esc(value = '') {
    return String(value).replace(/[&<>'"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[char]));
  }

  function toast(message) {
    toastEl.textContent = message;
    toastEl.classList.add('show');
    clearTimeout(toastEl._timer);
    toastEl._timer = setTimeout(() => toastEl.classList.remove('show'), 2600);
  }

  function scheduleCloudSave() {
    if (!syncConfig) return;
    clearTimeout(syncTimer);
    syncTimer = setTimeout(() => cloudSave(false, true), 900);
  }

  async function syncRequest(payload) {
    const response = await fetch(SYNC_ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload)
    });
    let data = {};
    try { data = await response.json(); } catch { data = { error: 'Réponse du serveur illisible.' }; }
    return { ok: response.ok, status: response.status, data };
  }

  function syncPayload(action, extra = {}) {
    return {
      action,
      clubCode: syncConfig.clubCode,
      accessCode: syncConfig.accessCode,
      coachName: syncConfig.coachName,
      ...extra
    };
  }

  async function cloudSave(force = false, silent = false) {
    if (!syncConfig || syncBusy || !syncConfig.pending && !force) return;
    if (!navigator.onLine) {
      syncConfig.status = 'offline'; saveSyncConfig();
      if (!silent) toast('Hors connexion : modifications conservées sur cet appareil');
      if (route === 'dashboard') render();
      return;
    }
    syncBusy = true;
    const changeCounterAtStart = localChangeCounter;
    syncConfig.status = 'syncing'; saveSyncConfig();
    if (route === 'dashboard' && !modal.open) render();
    try {
      const result = await syncRequest(syncPayload('save', {
        revision: syncConfig.revision || 0,
        force,
        clubName: state.clubName || syncConfig.clubName,
        data: state
      }));
      if (result.ok) {
        syncConfig.revision = result.data.revision;
        syncConfig.updatedAt = result.data.updatedAt;
        syncConfig.updatedBy = result.data.updatedBy;
        syncConfig.clubName = result.data.clubName;
        syncConfig.pending = localChangeCounter !== changeCounterAtStart;
        syncConfig.status = syncConfig.pending ? 'pending' : 'synced';
        syncConflict = null;
        saveSyncConfig();
        if (!silent) toast('Données synchronisées');
      } else if (result.status === 409) {
        syncConfig.status = 'conflict';
        syncConflict = result.data.remote || null;
        saveSyncConfig();
        if (!silent) toast('Conflit détecté : choisissez la version à conserver');
      } else {
        syncConfig.status = 'error'; saveSyncConfig();
        if (!silent) toast(result.data.error || 'Synchronisation impossible');
      }
    } catch (error) {
      syncConfig.status = navigator.onLine ? 'error' : 'offline';
      saveSyncConfig();
      if (!silent) toast('Synchronisation indisponible, données conservées localement');
    } finally {
      syncBusy = false;
      if (syncConfig?.pending && syncConfig.status !== 'conflict') scheduleCloudSave();
      if (route === 'dashboard' && !modal.open) render();
    }
  }

  async function cloudLoad({ silent = false, confirmReplace = false } = {}) {
    if (!syncConfig || syncBusy) return;
    if (confirmReplace && syncConfig.pending && !confirm('Des modifications locales ne sont pas synchronisées. Les remplacer par la version centrale ?')) return;
    syncBusy = true;
    syncConfig.status = 'syncing'; saveSyncConfig();
    if (route === 'dashboard' && !modal.open) render();
    try {
      const result = await syncRequest(syncPayload('load'));
      if (!result.ok) throw new Error(result.data.error || 'Chargement impossible');
      state = { ...blankState(), ...result.data.data, customEvents: result.data.data.customEvents || [] };
      state.clubName = result.data.clubName || state.clubName;
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      syncConfig.revision = result.data.revision;
      syncConfig.updatedAt = result.data.updatedAt;
      syncConfig.updatedBy = result.data.updatedBy;
      syncConfig.clubName = result.data.clubName;
      syncConfig.pending = false;
      syncConfig.status = 'synced';
      syncConflict = null;
      saveSyncConfig();
      if (!silent) toast('Dernières données récupérées');
    } catch (error) {
      syncConfig.status = navigator.onLine ? 'error' : 'offline'; saveSyncConfig();
      if (!silent) toast(error.message || 'Récupération impossible');
    } finally {
      syncBusy = false;
      render();
    }
  }

  function renderClubConnectionForm(mode) {
    const creating = mode === 'create';
    openModal(creating ? 'Créer un espace club' : 'Rejoindre un club', 'SYNCHRONISATION MULTI-APPAREILS', `
      <div class="notice">${creating ? 'Les données actuelles seront envoyées dans le nouvel espace central.' : 'Utilisez le code club et le code d’accès transmis par le club. Les données centrales remplaceront les données locales après confirmation.'}</div>
      <div class="form-grid" style="margin-top:16px">
        ${creating ? '<div class="field"><label for="sync-club-name">Nom du club</label><input id="sync-club-name" maxlength="120" placeholder="Ex. AC des Rives"></div>' : ''}
        <div class="field"><label for="sync-club-code">Code club</label><input id="sync-club-code" maxlength="24" autocapitalize="characters" placeholder="Ex. ACRIVES-27"><small>4 à 24 caractères : lettres, chiffres et tirets.</small></div>
        <div class="field"><label for="sync-access-code">Code d’accès partagé</label><input id="sync-access-code" type="password" minlength="6" maxlength="64" autocomplete="current-password" placeholder="6 caractères minimum"><small>À communiquer uniquement aux coachs autorisés.</small></div>
        <div class="field"><label for="sync-coach-name">Votre nom</label><input id="sync-coach-name" maxlength="80" value="${esc(syncConfig?.coachName || '')}" placeholder="Ex. Olivier"></div>
      </div>
      <p class="form-error" id="form-error"></p>
      <div class="form-actions"><button class="button ghost" type="button" data-action="close-modal">Annuler</button><button class="button primary" type="button" data-action="connect-club" data-mode="${mode}">${creating ? 'Créer et synchroniser' : 'Rejoindre'}</button></div>`);
  }

  async function connectClub(mode) {
    const clubCode = document.querySelector('#sync-club-code').value.trim().toUpperCase().replace(/[^A-Z0-9-]/g, '');
    const accessCode = document.querySelector('#sync-access-code').value;
    const coachName = document.querySelector('#sync-coach-name').value.trim();
    const clubName = mode === 'create' ? document.querySelector('#sync-club-name').value.trim() : '';
    const error = document.querySelector('#form-error');
    if (!/^[A-Z0-9][A-Z0-9-]{3,23}$/.test(clubCode)) { error.textContent = 'Le code club doit contenir 4 à 24 lettres, chiffres ou tirets.'; return; }
    if (accessCode.length < 6) { error.textContent = 'Le code d’accès doit contenir au moins 6 caractères.'; return; }
    if (!coachName) { error.textContent = 'Indiquez votre nom pour identifier les synchronisations.'; return; }
    if (mode === 'create' && !clubName) { error.textContent = 'Indiquez le nom du club.'; return; }
    error.textContent = 'Connexion en cours…';
    try {
      const result = await syncRequest({ action: mode === 'create' ? 'create' : 'load', clubCode, accessCode, coachName, clubName, data: state });
      if (!result.ok) { error.textContent = result.data.error || 'Connexion impossible.'; return; }
      if (mode === 'join' && (state.athletes.length || state.competitions.length) && !confirm('Remplacer les données présentes sur cet appareil par celles du club ?')) return;
      if (mode === 'join') state = { ...blankState(), ...result.data.data, customEvents: result.data.data.customEvents || [] };
      state.clubName = result.data.clubName || clubName;
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      syncConfig = {
        clubCode, accessCode, coachName,
        clubName: result.data.clubName || clubName,
        revision: result.data.revision,
        updatedAt: result.data.updatedAt,
        updatedBy: result.data.updatedBy,
        pending: false,
        status: 'synced'
      };
      saveSyncConfig(); closeModal(); render(); toast(mode === 'create' ? 'Espace club créé' : 'Club rejoint et données récupérées');
    } catch (requestError) {
      error.textContent = 'Service central indisponible. Vérifiez la connexion et le déploiement Netlify.';
    }
  }

  function disconnectClub() {
    if (!confirm('Déconnecter cet appareil ? Les données locales resteront disponibles.')) return;
    syncConfig = null; syncConflict = null; clearTimeout(syncTimer); saveSyncConfig(); render(); toast('Appareil déconnecté du club');
  }

  function resolveConflict(useRemote) {
    if (!syncConflict && useRemote) { toast('Rechargez les données centrales'); return; }
    if (useRemote) {
      state = { ...blankState(), ...syncConflict.data, customEvents: syncConflict.data.customEvents || [] };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      syncConfig.revision = syncConflict.revision;
      syncConfig.updatedAt = syncConflict.updatedAt;
      syncConfig.updatedBy = syncConflict.updatedBy;
      syncConfig.pending = false;
      syncConfig.status = 'synced';
      syncConflict = null; saveSyncConfig(); closeModal(); render(); toast('Version centrale conservée');
    } else {
      if (syncConflict?.revision) syncConfig.revision = syncConflict.revision;
      syncConfig.pending = true; saveSyncConfig(); closeModal(); cloudSave(true, false);
    }
  }

  function renderConflictModal() {
    openModal('Conflit de synchronisation', 'CHOISIR LA VERSION À CONSERVER', `
      <div class="notice warning">Un autre coach a enregistré des modifications pendant que cet appareil travaillait sur une version plus ancienne.</div>
      <div class="form-grid two" style="margin-top:16px">
        <button class="card" type="button" data-action="resolve-conflict" data-choice="remote"><h3>Version centrale</h3><p class="muted small">Dernière modification : ${esc(syncConflict?.updatedBy || 'autre coach')} ${syncConflict?.updatedAt ? `· ${esc(new Date(syncConflict.updatedAt).toLocaleString('fr-FR'))}` : ''}</p><span class="button secondary">Récupérer</span></button>
        <button class="card" type="button" data-action="resolve-conflict" data-choice="local"><h3>Version de cet appareil</h3><p class="muted small">Remplace la version centrale par les données locales actuelles.</p><span class="button danger">Forcer l’envoi</span></button>
      </div>`);
  }

  function formatDate(dateString, long = false) {
    if (!dateString) return 'Date à préciser';
    const date = new Date(`${dateString}T12:00:00`);
    return new Intl.DateTimeFormat('fr-FR', long
      ? { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }
      : { day: 'numeric', month: 'short', year: 'numeric' }).format(date);
  }

  function dateParts(dateString) {
    if (!dateString) return { day: '--', month: '---' };
    const date = new Date(`${dateString}T12:00:00`);
    return {
      day: new Intl.DateTimeFormat('fr-FR', { day: '2-digit' }).format(date),
      month: new Intl.DateTimeFormat('fr-FR', { month: 'short' }).format(date).replace('.', '')
    };
  }

  function athleteName(athlete) {
    return `${athlete.firstName || ''} ${athlete.lastName || ''}`.trim();
  }

  function initials(athlete) {
    return `${(athlete.firstName || '?')[0]}${(athlete.lastName || '?')[0]}`.toUpperCase();
  }

  function categoryKey(athlete) {
    if (!athlete) return null;
    if (athlete.category === 'PO') return 'PO';
    if (athlete.category === 'BE') return athlete.sex === 'F' ? 'BEF' : 'BEM';
    if (athlete.category === 'MI') return athlete.sex === 'F' ? 'MIF' : 'MIM';
    return null;
  }

  function categoryDisplay(athlete) {
    const base = CATEGORY_LABELS[athlete.category] || athlete.category;
    return `${base} · ${athlete.sex === 'F' ? 'Fille' : 'Garçon'}`;
  }

  function allEvents() {
    if (!pointsData) return state.customEvents;
    return [
      ...Object.entries(pointsData.events).map(([id, event]) => ({ id, ...event, custom: false })),
      ...state.customEvents.map(event => ({ ...event, custom: true }))
    ];
  }

  function getEvent(eventId) {
    return allEvents().find(event => event.id === eventId) || { id: eventId, name: 'Épreuve supprimée', kind: 'other', unit: 'text', custom: true };
  }

  function eventHint(event) {
    if (event.unit === 'time') return 'Ex. 6,48 ou 2:59,24';
    if (event.unit === 'distance') return 'Ex. 1,73 ou 15,50 (m)';
    return 'Saisir la performance';
  }

  function openModal(title, eyebrow, html) {
    modalTitle.textContent = title;
    modalEyebrow.textContent = eyebrow || '';
    modalBody.innerHTML = html;
    if (!modal.open) modal.showModal();
  }

  function closeModal() {
    if (modal.open) modal.close();
  }

  function emptyState(symbol, title, text, buttonLabel = '', action = '') {
    return `<div class="card empty"><div class="empty-symbol">${symbol}</div><h2>${esc(title)}</h2><p>${esc(text)}</p>${buttonLabel ? `<button class="button primary" data-action="${action}">${esc(buttonLabel)}</button>` : ''}</div>`;
  }

  function progressForCompetition(comp) {
    const participantCount = comp.participants?.length || 0;
    const expected = (comp.participants || []).reduce((sum, participant) => sum + (participant.eventIds?.length || 0), 0);
    const completedKeys = new Set((comp.results || []).filter(r => r.performance).map(r => `${r.athleteId}:${r.eventId}`));
    return { participantCount, expected, completed: completedKeys.size, percent: expected ? Math.min(100, Math.round(completedKeys.size / expected * 100)) : 0 };
  }

  function render() {
    document.querySelectorAll('.bottom-nav button').forEach(button => button.classList.toggle('active', button.dataset.route === route));
    const screens = {
      dashboard: ['Tableau de bord', renderDashboard],
      athletes: ['Athlètes', renderAthletes],
      competitions: [activeCompetitionId ? 'Compétition' : 'Compétitions', activeCompetitionId ? renderCompetitionDetail : renderCompetitions],
      exports: ['Résultats & partage', renderExports]
    };
    const [title, renderer] = screens[route] || screens.dashboard;
    pageTitle.textContent = title;
    app.innerHTML = renderer();
    bindDynamicInputs();
  }

  function renderDashboard() {
    const today = new Date().toISOString().slice(0, 10);
    const upcoming = [...state.competitions].filter(c => !c.date || c.date >= today).sort((a, b) => (a.date || '9999').localeCompare(b.date || '9999'))[0];
    const totalResults = state.competitions.reduce((sum, c) => sum + (c.results?.length || 0), 0);
    const records = state.competitions.flatMap(c => c.results || []).filter(r => r.pb || r.clubRecord).length;
    const recent = state.competitions.flatMap(comp => (comp.results || []).map(result => ({ comp, result }))).slice(-5).reverse();

    return `
      ${upcoming ? renderNextCompetition(upcoming) : `
        <section class="card hero">
          <p class="eyebrow" style="color:#bae6fd">PRÊT POUR LA SAISON</p>
          <h2>Centralisez vos compétitions</h2>
          <p class="muted">Athlètes, engagements, performances et points triathlon, même hors connexion.</p>
          <div class="hero-actions">
            <button class="button light" data-action="add-athlete">+ Athlète</button>
            <button class="button ghost" data-action="add-competition">+ Compétition</button>
          </div>
        </section>`}
      <section class="stats-grid">
        <div class="card stat"><strong>${state.athletes.length}</strong><span>Athlètes</span></div>
        <div class="card stat"><strong>${totalResults}</strong><span>Résultats</span></div>
        <div class="card stat"><strong>${records}</strong><span>Records</span></div>
      </section>
      <div class="section-heading"><h2>Actions rapides</h2></div>
      <section class="cards-2">
        <button class="card list-card" style="width:100%;text-align:left" data-action="add-athlete">
          <span class="avatar">+</span><span class="grow"><h3>Ajouter un athlète</h3><span class="muted small">Préparer la liste de saison</span></span>
        </button>
        <button class="card list-card" style="width:100%;text-align:left" data-action="add-competition">
          <span class="avatar f">⚑</span><span class="grow"><h3>Créer une compétition</h3><span class="muted small">Choisir les épreuves et engagés</span></span>
        </button>
      </section>
      <div class="section-heading"><h2>Dernières performances</h2>${recent.length ? '<button class="chip" data-route-link="exports">Tout voir</button>' : ''}</div>
      ${recent.length ? recent.map(({ comp, result }) => renderRecentResult(comp, result)).join('') : emptyState('↗', 'Aucun résultat', 'Les performances saisies pendant une compétition apparaîtront ici.')}
      <div class="section-heading"><h2>Club & synchronisation</h2></div>
      ${renderSyncCard()}
      <div class="section-heading"><h2>Sauvegarde</h2></div>
      <section class="card">
        <p class="small muted">La sauvegarde JSON reste utile pour archiver une saison ou restaurer les données indépendamment du stockage central.</p>
        <div class="hero-actions">
          <button class="button secondary" data-action="backup-export">Sauvegarder</button>
          <button class="button ghost" data-action="backup-import">Restaurer</button>
        </div>
      </section>`;
  }

  function renderSyncCard() {
    if (!syncConfig) return `<section class="card sync-card">
      <div class="sync-status"><span class="sync-dot idle"></span><div><h3>Aucun club connecté</h3><p class="muted small">Créez un espace central ou rejoignez un club depuis n’importe quel téléphone ou ordinateur.</p></div></div>
      <div class="hero-actions"><button class="button primary" data-action="create-club">Créer un espace</button><button class="button secondary" data-action="join-club">Rejoindre avec un code</button></div>
    </section>`;
    const labels = {
      synced: ['Synchronisé', 'ok'], syncing: ['Synchronisation…', 'working'], pending: ['En attente d’envoi', 'working'],
      offline: ['Hors connexion · en attente', 'offline'], conflict: ['Conflit à résoudre', 'error'], error: ['Erreur de synchronisation', 'error'], idle: ['Connecté', 'ok']
    };
    const [label, dot] = labels[syncConfig.status] || labels.idle;
    return `<section class="card sync-card">
      <div class="sync-status"><span class="sync-dot ${dot}"></span><div class="grow"><p class="eyebrow">${esc(syncConfig.clubCode)}</p><h3>${esc(syncConfig.clubName || state.clubName || 'Club')}</h3><p class="muted small">${label}${syncConfig.updatedBy ? ` · par ${esc(syncConfig.updatedBy)}` : ''}${syncConfig.updatedAt ? ` · ${esc(new Date(syncConfig.updatedAt).toLocaleString('fr-FR'))}` : ''}</p></div><span class="badge ${syncConfig.status === 'conflict' ? 'orange' : 'green'}">${label}</span></div>
      <div class="hero-actions">
        ${syncConfig.status === 'conflict' ? '<button class="button danger" data-action="show-conflict">Résoudre</button>' : '<button class="button primary" data-action="sync-now">Synchroniser</button>'}
        <button class="button secondary" data-action="pull-cloud">Récupérer</button>
        <button class="button ghost" data-action="disconnect-club">Déconnecter</button>
      </div>
    </section>`;
  }

  function renderNextCompetition(comp) {
    const progress = progressForCompetition(comp);
    return `<section class="card hero">
      <p class="eyebrow" style="color:#bae6fd">PROCHAINE COMPÉTITION</p>
      <h2>${esc(comp.name || comp.location || 'Compétition')}</h2>
      <p class="muted">${esc(formatDate(comp.date, true))}${comp.location ? ` · ${esc(comp.location)}` : ''}</p>
      <div class="badges"><span class="badge">${esc(comp.venueType)}</span><span class="badge orange">${comp.format === 'triathlon' ? 'Triathlon' : 'Individuel'}</span><span class="badge green">${progress.participantCount} engagé${progress.participantCount > 1 ? 's' : ''}</span></div>
      <div class="hero-actions"><button class="button light" data-action="open-competition" data-id="${comp.id}">Ouvrir la compétition</button></div>
    </section>`;
  }

  function renderRecentResult(comp, result) {
    const athlete = state.athletes.find(a => a.id === result.athleteId);
    const event = getEvent(result.eventId);
    if (!athlete) return '';
    return `<article class="card list-card">
      <span class="avatar ${athlete.sex === 'F' ? 'f' : ''}">${initials(athlete)}</span>
      <div class="grow"><h3>${esc(athleteName(athlete))} · ${esc(event.name)}</h3><div class="result-value">${esc(result.performance)}</div><div class="result-meta">${esc(comp.name)}${result.round ? ` · ${esc(result.round)}` : ''}${result.points != null ? ` · ${result.points} pts` : ''}</div></div>
      ${medalHtml(result.rank)}
    </article>`;
  }

  function renderAthletes() {
    const filtered = state.athletes
      .filter(a => athleteCategoryFilter === 'ALL' || a.category === athleteCategoryFilter)
      .filter(a => athleteName(a).toLowerCase().includes(athleteSearch.toLowerCase()))
      .sort((a, b) => athleteName(a).localeCompare(athleteName(b), 'fr'));
    const categories = ['ALL', ...new Set(state.athletes.map(a => a.category))];
    return `
      <input id="athlete-search" class="search" type="search" placeholder="Rechercher un athlète…" value="${esc(athleteSearch)}" aria-label="Rechercher un athlète">
      <div class="filter-row" style="margin-top:10px">${categories.map(cat => `<button class="chip ${cat === athleteCategoryFilter ? 'selected' : ''}" data-action="filter-athletes" data-category="${cat}">${cat === 'ALL' ? 'Tous' : esc(CATEGORY_LABELS[cat] || cat)}</button>`).join('')}</div>
      <div class="section-heading"><h2>${filtered.length} athlète${filtered.length > 1 ? 's' : ''}</h2><div class="hero-actions" style="margin-top:0"><button class="button ghost" data-action="open-bulk-import">Importer</button><button class="button secondary" data-action="add-athlete">+ Ajouter</button></div></div>
      ${filtered.length ? `<section class="cards-2">${filtered.map(renderAthleteCard).join('')}</section>` : emptyState('♟', 'Aucun athlète', athleteSearch ? 'Aucun athlète ne correspond à cette recherche.' : 'Ajoutez les athlètes au début de la saison.', 'Ajouter un athlète', 'add-athlete')}
      <button class="fab" data-action="add-athlete" aria-label="Ajouter un athlète">+</button>`;
  }

  function renderAthleteCard(athlete) {
    const resultCount = state.competitions.reduce((sum, c) => sum + (c.results || []).filter(r => r.athleteId === athlete.id).length, 0);
    return `<article class="card list-card">
      <span class="avatar ${athlete.sex === 'F' ? 'f' : ''}">${initials(athlete)}</span>
      <div class="grow"><h3>${esc(athleteName(athlete))}</h3><div class="muted small">${esc(categoryDisplay(athlete))} · ${resultCount} résultat${resultCount > 1 ? 's' : ''}</div></div>
      <div class="row-actions"><button data-action="edit-athlete" data-id="${athlete.id}" aria-label="Modifier">✎</button><button data-action="delete-athlete" data-id="${athlete.id}" aria-label="Supprimer">×</button></div>
    </article>`;
  }

  function renderCompetitions() {
    const competitions = [...state.competitions].sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    return `
      <div class="section-heading"><div><h2>Calendrier</h2><span class="muted small">Préparez puis saisissez sur le terrain</span></div><button class="button secondary" data-action="add-competition">+ Ajouter</button></div>
      ${competitions.length ? competitions.map(renderCompetitionCard).join('') : emptyState('⚑', 'Aucune compétition', 'Créez une compétition puis sélectionnez les athlètes et leurs épreuves.', 'Créer une compétition', 'add-competition')}
      <button class="fab" data-action="add-competition" aria-label="Créer une compétition">+</button>`;
  }

  function renderCompetitionCard(comp) {
    const parts = dateParts(comp.date);
    const progress = progressForCompetition(comp);
    return `<article class="card competition-card">
      <div class="comp-top">
        <div class="date-block"><strong>${parts.day}</strong><span>${esc(parts.month)}</span></div>
        <div class="grow"><h2>${esc(comp.name || comp.location || 'Compétition')}</h2><p class="muted small">${esc(comp.location || 'Lieu à préciser')}</p><div class="badges"><span class="badge">${esc(comp.venueType)}</span><span class="badge orange">${comp.format === 'triathlon' ? 'Triathlon' : 'Individuel'}</span><span class="badge gray">${progress.participantCount} engagé${progress.participantCount > 1 ? 's' : ''}</span></div></div>
        <div class="row-actions"><button data-action="edit-competition" data-id="${comp.id}" aria-label="Modifier">✎</button></div>
      </div>
      <div class="progress" title="${progress.percent}% des épreuves renseignées"><span style="width:${progress.percent}%"></span></div>
      <div class="hero-actions"><button class="button primary" data-action="open-competition" data-id="${comp.id}">Gérer</button><button class="button ghost" data-action="competition-export" data-id="${comp.id}">Résultats</button></div>
    </article>`;
  }

  function renderCompetitionDetail() {
    const comp = state.competitions.find(c => c.id === activeCompetitionId);
    if (!comp) {
      activeCompetitionId = null;
      return emptyState('!', 'Compétition introuvable', 'Cette compétition a été supprimée.', 'Retour', 'back-competitions');
    }
    const progress = progressForCompetition(comp);
    const tabs = [
      ['prepare', 'Préparation'], ['live', 'Saisie'], ['summary', 'Synthèse']
    ];
    return `
      <button class="back-link" data-action="back-competitions">← Toutes les compétitions</button>
      <section class="card" style="margin-bottom:14px">
        <div class="comp-top"><div><p class="eyebrow">${esc(formatDate(comp.date))}</p><h2>${esc(comp.name || 'Compétition')}</h2><p class="muted small">${esc(comp.location || 'Lieu à préciser')} · ${esc(comp.venueType)} · ${comp.format === 'triathlon' ? 'Triathlon' : 'Individuel'}</p></div><button class="icon-button" data-action="edit-competition" data-id="${comp.id}" aria-label="Modifier">✎</button></div>
        <div class="progress"><span style="width:${progress.percent}%"></span></div>
      </section>
      <div class="segmented">${tabs.map(([id, label]) => `<button data-action="competition-tab" data-tab="${id}" class="${competitionTab === id ? 'active' : ''}">${label}</button>`).join('')}</div>
      ${competitionTab === 'prepare' ? renderPreparation(comp) : competitionTab === 'live' ? renderLive(comp) : renderSummary(comp)}`;
  }

  function renderPreparation(comp) {
    if (!state.athletes.length) return emptyState('♟', 'Ajoutez d’abord des athlètes', 'La liste de saison est vide.', 'Ajouter un athlète', 'add-athlete');
    const participantMap = new Map((comp.participants || []).map(p => [p.athleteId, p]));
    return `
      <div class="notice">Sélectionnez les participants, puis touchez les épreuves retenues pour chacun.</div>
      <div class="section-heading"><h2>Engagements</h2><span class="badge green">${participantMap.size} sélectionné${participantMap.size > 1 ? 's' : ''}</span></div>
      ${[...state.athletes].sort((a,b) => athleteName(a).localeCompare(athleteName(b),'fr')).map(athlete => {
        const participant = participantMap.get(athlete.id);
        return `<article class="participant">
          <div class="participant-head"><label class="check-line"><input type="checkbox" data-action="toggle-participant" data-athlete-id="${athlete.id}" ${participant ? 'checked' : ''}><span class="avatar ${athlete.sex === 'F' ? 'f' : ''}">${initials(athlete)}</span><span class="grow"><strong>${esc(athleteName(athlete))}</strong><span class="muted small" style="display:block">${esc(categoryDisplay(athlete))}</span></span></label></div>
          ${participant ? `<div class="participant-events"><div class="event-selector">${(comp.eventIds || []).map(eventId => { const event = getEvent(eventId); const selected = participant.eventIds?.includes(eventId); return `<button class="event-pill ${selected ? 'selected' : ''}" data-action="toggle-participant-event" data-athlete-id="${athlete.id}" data-event-id="${eventId}">${selected ? '✓ ' : ''}${esc(event.name)}</button>`; }).join('') || '<span class="muted small">Aucune épreuve configurée pour la compétition.</span>'}</div></div>` : ''}
        </article>`;
      }).join('')}`;
  }

  function renderLive(comp) {
    const participants = (comp.participants || []).map(p => ({ ...p, athlete: state.athletes.find(a => a.id === p.athleteId) })).filter(p => p.athlete);
    if (!participants.length) return emptyState('♟', 'Aucun engagé', 'Sélectionnez les participants dans l’onglet Préparation.', 'Préparer', 'go-prepare');
    return `
      <div class="notice">Pour une course, ajoutez un second résultat en choisissant « Finale ». Le meilleur barème compte dans le total triathlon.</div>
      ${participants.map(participant => `<section style="margin-top:18px">
        <div class="section-heading"><div><h2>${esc(athleteName(participant.athlete))}</h2><span class="muted small">${esc(categoryDisplay(participant.athlete))}</span></div>${comp.format === 'triathlon' ? `<span class="badge gold">${triathlonTotal(comp, participant.athlete.id)} pts</span>` : ''}</div>
        ${(participant.eventIds || []).map(eventId => renderResultEvent(comp, participant.athlete, eventId)).join('') || emptyState('＋', 'Aucune épreuve', 'Choisissez les épreuves dans Préparation.')}
      </section>`).join('')}`;
  }

  function renderResultEvent(comp, athlete, eventId) {
    const event = getEvent(eventId);
    const results = (comp.results || []).filter(r => r.athleteId === athlete.id && r.eventId === eventId);
    return `<article class="card result-event">
      <header class="result-event-head"><div><strong>${esc(event.name)}</strong>${pointsData?.scoring?.[categoryKey(athlete)]?.[eventId] ? '<span class="badge green" style="margin-left:7px">Barémée</span>' : ''}</div><button class="button secondary" data-action="add-result" data-comp-id="${comp.id}" data-athlete-id="${athlete.id}" data-event-id="${eventId}">+ Résultat</button></header>
      ${results.length ? results.map(result => `<div class="result-row"><div><div><span class="result-value">${esc(result.performance)}</span>${recordIcons(result)}</div><div class="result-meta">${esc(result.round || 'Résultat')}${result.rank ? ` · ${ordinal(result.rank)}` : ''}${result.points != null ? ` · <span class="points">${result.points} pts</span>` : ''}</div></div><div style="display:flex;align-items:center;gap:4px">${medalHtml(result.rank)}<button class="icon-button" style="width:34px;height:34px;font-size:1rem" data-action="edit-result" data-comp-id="${comp.id}" data-result-id="${result.id}" aria-label="Modifier">✎</button></div></div>`).join('') : '<div class="empty small" style="padding:18px">Aucune performance saisie.</div>'}
    </article>`;
  }

  function renderSummary(comp) {
    const participants = (comp.participants || []).map(p => ({ ...p, athlete: state.athletes.find(a => a.id === p.athleteId) })).filter(p => p.athlete);
    return `
      <div class="hero-actions no-print" style="margin-top:0;margin-bottom:12px"><button class="button primary" data-action="competition-export" data-id="${comp.id}">Exporter / partager</button><button class="button ghost" data-action="print-summary">Imprimer</button></div>
      ${participants.length ? participants.map(p => {
        const results = (comp.results || []).filter(r => r.athleteId === p.athlete.id);
        return `<article class="card total-card"><div><h2>${esc(athleteName(p.athlete))}</h2><p class="muted small">${esc(categoryDisplay(p.athlete))}</p><div class="badges">${(p.eventIds || []).map(id => { const best = bestResult(results.filter(r => r.eventId === id), id); return `<span class="badge ${best ? 'green' : 'gray'}">${esc(getEvent(id).name)}${best ? ` · ${esc(best.performance)}${best.points != null ? ` · ${best.points} pts` : ''}` : ''}</span>`; }).join('')}</div></div>${comp.format === 'triathlon' ? `<div class="total-score"><strong>${triathlonTotal(comp, p.athlete.id)}</strong><span>POINTS</span></div>` : ''}</article>`;
      }).join('') : emptyState('∑', 'Aucun engagé', 'Préparez la compétition pour afficher sa synthèse.')}`;
  }

  function renderExports() {
    if (!state.competitions.length) return emptyState('⇧', 'Aucun résultat à exporter', 'Créez une compétition et saisissez des performances.', 'Créer une compétition', 'add-competition');
    const selectedId = exportCompetitionId || state.competitions[0].id;
    exportCompetitionId = selectedId;
    const comp = state.competitions.find(c => c.id === selectedId) || state.competitions[0];
    const rows = exportRows(comp);
    const grouped = groupExportRows(rows);
    return `
      <section class="card no-print">
        <div class="field"><label for="export-competition">Compétition</label><select id="export-competition">${[...state.competitions].sort((a,b)=>(b.date||'').localeCompare(a.date||'')).map(c => `<option value="${c.id}" ${c.id === comp.id ? 'selected' : ''}>${esc(c.name || c.location || 'Compétition')} · ${esc(formatDate(c.date))}</option>`).join('')}</select></div>
        <div class="hero-actions"><button class="button primary" data-action="export-csv" data-id="${comp.id}" ${rows.length ? '' : 'disabled'}>Tableau CSV</button><button class="button secondary" data-action="share-results" data-id="${comp.id}" ${rows.length ? '' : 'disabled'}>Partager</button><button class="button ghost" data-action="print-export" ${rows.length ? '' : 'disabled'}>Imprimer / PDF</button></div>
      </section>
      <div class="section-heading"><div><h2>${esc(comp.name || 'Compétition')}</h2><span class="muted small">${esc(formatDate(comp.date, true))} · ${esc(comp.location || '')}</span></div><span class="badge">${rows.length} ligne${rows.length > 1 ? 's' : ''}</span></div>
      ${rows.length ? renderExportGroups(grouped, comp) : emptyState('↗', 'Aucune performance', 'Saisissez les résultats depuis la compétition.')}`;
  }

  function renderExportGroups(grouped, comp) {
    return Object.entries(grouped).map(([category, byEvent]) => `<section class="export-group"><h3>${esc(category)}</h3>${Object.entries(byEvent).map(([eventName, rows]) => `<div class="table-wrap" style="margin-bottom:12px"><table><thead><tr><th>Épreuve</th><th>Classement</th><th>Athlète</th><th>Tour</th><th>Performance</th><th>Points</th><th>Records</th></tr></thead><tbody>${rows.map(row => `<tr class="${row.rank >= 1 && row.rank <= 3 ? `podium-${row.rank}` : ''}"><td>${esc(eventName)}</td><td>${row.rank ? `${medalText(row.rank)} ${ordinal(row.rank)}` : '—'}</td><td><strong>${esc(row.athlete)}</strong></td><td>${esc(row.round || '—')}</td><td><strong>${esc(row.performance)}</strong></td><td>${row.points ?? '—'}</td><td>${row.pb ? 'RP ' : ''}${row.clubRecord ? 'RC' : ''}</td></tr>`).join('')}</tbody></table></div>`).join('')}</section>`).join('');
  }

  function renderAthleteForm(athlete = {}) {
    openModal(athlete.id ? 'Modifier l’athlète' : 'Nouvel athlète', 'LISTE DE SAISON', `
      <div class="form-grid two">
        <div class="field"><label for="athlete-first">Prénom</label><input id="athlete-first" name="firstName" required value="${esc(athlete.firstName || '')}" autocomplete="given-name"></div>
        <div class="field"><label for="athlete-last">Nom</label><input id="athlete-last" name="lastName" required value="${esc(athlete.lastName || '')}" autocomplete="family-name"></div>
        <div class="field"><label for="athlete-category">Catégorie</label><select id="athlete-category" name="category">${Object.entries(CATEGORY_LABELS).map(([code,label]) => `<option value="${code}" ${athlete.category === code ? 'selected' : ''}>${label} (${code})</option>`).join('')}</select></div>
        <div class="field"><label for="athlete-sex">Sexe</label><select id="athlete-sex" name="sex"><option value="M" ${athlete.sex !== 'F' ? 'selected' : ''}>Garçon</option><option value="F" ${athlete.sex === 'F' ? 'selected' : ''}>Fille</option></select></div>
      </div>
      <p class="form-error" id="form-error"></p>
      <div class="form-actions"><button class="button ghost" type="button" data-action="close-modal">Annuler</button><button class="button primary" type="button" data-action="save-athlete" data-id="${athlete.id || ''}">Enregistrer</button></div>`);
  }

  function renderCompetitionForm(comp = {}) {
    const selectedEvents = new Set(comp.eventIds || []);
    const eventGroups = [
      ['Courses', allEvents().filter(e => e.kind === 'race')],
      ['Sauts', allEvents().filter(e => e.kind === 'jump')],
      ['Lancers', allEvents().filter(e => e.kind === 'throw')],
      ['Autres', allEvents().filter(e => !['race','jump','throw'].includes(e.kind))]
    ].filter(([, events]) => events.length);
    openModal(comp.id ? 'Modifier la compétition' : 'Nouvelle compétition', 'CALENDRIER', `
      <div class="form-grid two">
        <div class="field full"><label for="comp-name">Nom</label><input id="comp-name" value="${esc(comp.name || '')}" placeholder="Ex. Championnats départementaux"></div>
        <div class="field"><label for="comp-date">Date</label><input id="comp-date" type="date" value="${esc(comp.date || '')}"></div>
        <div class="field"><label for="comp-location">Lieu</label><input id="comp-location" value="${esc(comp.location || '')}" placeholder="Stade, ville…"></div>
        <div class="field"><label for="comp-type">Type</label><select id="comp-type">${Object.keys(TYPE_LABELS).map(type => `<option ${comp.venueType === type ? 'selected' : ''}>${type}</option>`).join('')}</select></div>
        <div class="field"><label for="comp-format">Format</label><select id="comp-format"><option value="triathlon" ${comp.format !== 'individual' ? 'selected' : ''}>Triathlon</option><option value="individual" ${comp.format === 'individual' ? 'selected' : ''}>Individuel</option></select></div>
      </div>
      <div class="section-heading"><h2>Épreuves possibles</h2><button class="chip" type="button" data-action="add-custom-event" data-comp-id="${comp.id || ''}">+ Autre</button></div>
      ${eventGroups.map(([name, events]) => `<h3>${name}</h3><div class="check-grid" style="margin-bottom:14px">${events.map(event => `<label class="checkbox-card"><input class="comp-event" type="checkbox" value="${event.id}" ${selectedEvents.has(event.id) ? 'checked' : ''}><span>${esc(event.name)}</span></label>`).join('')}</div>`).join('')}
      <p class="form-error" id="form-error"></p>
      <div class="form-actions">${comp.id ? `<button class="button danger" type="button" data-action="delete-competition" data-id="${comp.id}">Supprimer</button>` : ''}<button class="button ghost" type="button" data-action="close-modal">Annuler</button><button class="button primary" type="button" data-action="save-competition" data-id="${comp.id || ''}">Enregistrer</button></div>`);
  }

  function renderCustomEventForm() {
    openModal('Ajouter une épreuve', 'ÉPREUVE PERSONNALISÉE', `
      <div class="form-grid">
        <div class="field"><label for="custom-name">Nom de l’épreuve</label><input id="custom-name" placeholder="Ex. 100 m, cross 2 km…"></div>
        <div class="field"><label for="custom-kind">Famille</label><select id="custom-kind"><option value="race">Course</option><option value="jump">Saut</option><option value="throw">Lancer</option><option value="other">Autre</option></select></div>
        <div class="field"><label for="custom-unit">Type de performance</label><select id="custom-unit"><option value="time">Temps</option><option value="distance">Distance</option><option value="text">Texte libre</option></select></div>
      </div>
      <div class="form-actions"><button class="button ghost" type="button" data-action="close-modal">Annuler</button><button class="button primary" type="button" data-action="save-custom-event">Ajouter</button></div>`);
  }

  function captureCompetitionDraft(id = '') {
    return {
      id,
      name: document.querySelector('#comp-name')?.value || '',
      date: document.querySelector('#comp-date')?.value || '',
      location: document.querySelector('#comp-location')?.value || '',
      venueType: document.querySelector('#comp-type')?.value || 'Salle',
      format: document.querySelector('#comp-format')?.value || 'triathlon',
      eventIds: [...document.querySelectorAll('.comp-event:checked')].map(input => input.value)
    };
  }

  function renderResultForm(comp, athlete, event, result = {}) {
    const computed = result.performance ? scoreFor(athlete, event.id, result.performance) : null;
    openModal(result.id ? 'Modifier le résultat' : 'Saisir une performance', `${athleteName(athlete)} · ${event.name}`, `
      <div class="form-grid two">
        <div class="field"><label for="result-round">Tour</label><select id="result-round">${ROUND_OPTIONS.map(round => `<option ${result.round === round ? 'selected' : ''}>${round}</option>`).join('')}</select></div>
        <div class="field"><label for="result-performance">Performance</label><input id="result-performance" inputmode="decimal" value="${esc(result.performance || '')}" placeholder="${esc(eventHint(event))}"><small>${esc(eventHint(event))}</small></div>
        <div class="field"><label for="result-rank">Classement (facultatif)</label><input id="result-rank" inputmode="numeric" type="number" min="1" value="${esc(result.rank || '')}" placeholder="Ex. 1"></div>
        <div class="field"><span>Points triathlon</span><div id="points-preview" class="total-score" style="text-align:left"><strong>${computed ?? '—'}</strong><span>${computed == null ? 'NON BARÉMÉ / À SAISIR' : 'CALCULÉS'}</span></div></div>
        <label class="checkbox-card"><input id="result-pb" type="checkbox" ${result.pb ? 'checked' : ''}><span><strong>RP</strong> · Record personnel</span></label>
        <label class="checkbox-card"><input id="result-club" type="checkbox" ${result.clubRecord ? 'checked' : ''}><span><strong>RC</strong> · Record du club</span></label>
      </div>
      <p class="form-error" id="form-error"></p>
      <div class="form-actions">${result.id ? `<button class="button danger" type="button" data-action="delete-result" data-comp-id="${comp.id}" data-result-id="${result.id}">Supprimer</button>` : ''}<button class="button ghost" type="button" data-action="close-modal">Annuler</button><button class="button primary" type="button" data-action="save-result" data-comp-id="${comp.id}" data-athlete-id="${athlete.id}" data-event-id="${event.id}" data-result-id="${result.id || ''}">Enregistrer</button></div>`);
    document.querySelector('#result-performance')?.addEventListener('input', eventInput => {
      const score = scoreFor(athlete, event.id, eventInput.target.value);
      const preview = document.querySelector('#points-preview');
      preview.innerHTML = `<strong>${score ?? '—'}</strong><span>${score == null ? 'NON BARÉMÉ / FORMAT INVALIDE' : 'CALCULÉS'}</span>`;
    });
  }

  function parsePerformance(value, eventId) {
    const event = getEvent(eventId);
    let input = String(value || '').trim().toLowerCase();
    if (!input) return null;
    if (event.unit === 'time') {
      input = input.replace(/\s/g, '').replace(',', '.').replace(/[’']/g, ':').replace(/[”"]/g, '.').replace(/s/g, '');
      const parts = input.split(':');
      let seconds;
      if (parts.length === 2) seconds = Number(parts[0]) * 60 + Number(parts[1]);
      else seconds = Number(parts[0]);
      return Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds * 100) : null;
    }
    if (event.unit === 'distance') {
      const numeric = Number(input.replace(',', '.').replace(/m/g, '').trim());
      if (!Number.isFinite(numeric) || numeric <= 0) return null;
      return numeric > 100 ? Math.round(numeric) : Math.round(numeric * 100);
    }
    return input ? input : null;
  }

  function rawThreshold(eventId, raw) {
    if (raw == null) return null;
    const event = getEvent(eventId);
    if (event.unit !== 'time') return raw;
    if (['1000m', '2000m', 'walk1000', 'walk2000', 'walk3000'].includes(eventId)) {
      const text = String(raw).padStart(5, '0');
      const minutes = Number(text.slice(0, -4));
      const seconds = Number(text.slice(-4, -2));
      const centiseconds = Number(text.slice(-2));
      return (minutes * 60 + seconds) * 100 + centiseconds;
    }
    return raw;
  }

  function scoreFor(athlete, eventId, performance) {
    const key = categoryKey(athlete);
    const standards = pointsData?.scoring?.[key]?.[eventId];
    const event = getEvent(eventId);
    const normalized = parsePerformance(performance, eventId);
    if (!standards || normalized == null || typeof normalized !== 'number') return null;
    let score = 0;
    for (const standard of standards) {
      if (standard.raw == null) continue;
      if (standard.raw === 0 && standard.points === 1) {
        score = Math.max(score, 1);
        continue;
      }
      const threshold = rawThreshold(eventId, standard.raw);
      const achieved = event.unit === 'time' ? normalized <= threshold : normalized >= threshold;
      if (achieved) score = Math.max(score, standard.points);
    }
    return score;
  }

  function bestResult(results, eventId) {
    if (!results.length) return null;
    const event = getEvent(eventId);
    return [...results].sort((a, b) => {
      if (a.points != null || b.points != null) return (b.points ?? -1) - (a.points ?? -1);
      const pa = parsePerformance(a.performance, eventId);
      const pb = parsePerformance(b.performance, eventId);
      if (typeof pa !== 'number' || typeof pb !== 'number') return 0;
      return event.unit === 'time' ? pa - pb : pb - pa;
    })[0];
  }

  function triathlonTotal(comp, athleteId) {
    const participant = (comp.participants || []).find(p => p.athleteId === athleteId);
    if (!participant) return 0;
    return (participant.eventIds || []).reduce((total, eventId) => {
      const best = bestResult((comp.results || []).filter(r => r.athleteId === athleteId && r.eventId === eventId), eventId);
      return total + (best?.points || 0);
    }, 0);
  }

  function medalHtml(rank) {
    const number = Number(rank);
    if (![1,2,3].includes(number)) return '';
    const classes = ['', 'gold', 'silver', 'bronze'];
    return `<span class="medal ${classes[number]}" title="${medalText(number)}">${number}</span>`;
  }

  function medalText(rank) {
    return Number(rank) === 1 ? 'OR' : Number(rank) === 2 ? 'ARGENT' : Number(rank) === 3 ? 'BRONZE' : '';
  }

  function ordinal(rank) {
    return Number(rank) === 1 ? '1er' : `${rank}e`;
  }

  function recordIcons(result) {
    return `<span class="record-icons">${result.pb ? '<span class="record pb" title="Record personnel">RP</span>' : ''}${result.clubRecord ? '<span class="record club" title="Record du club">RC</span>' : ''}</span>`;
  }

  function exportRows(comp) {
    return (comp.results || []).map(result => {
      const athlete = state.athletes.find(a => a.id === result.athleteId);
      const event = getEvent(result.eventId);
      if (!athlete) return null;
      return { category: categoryDisplay(athlete), categoryCode: athlete.category, sex: athlete.sex, event: event.name, athlete: athleteName(athlete), round: result.round, performance: result.performance, rank: Number(result.rank) || null, points: result.points, pb: result.pb, clubRecord: result.clubRecord };
    }).filter(Boolean).sort((a, b) => a.category.localeCompare(b.category, 'fr') || a.event.localeCompare(b.event, 'fr') || (a.rank || 9999) - (b.rank || 9999) || a.athlete.localeCompare(b.athlete, 'fr'));
  }

  function groupExportRows(rows) {
    return rows.reduce((groups, row) => {
      groups[row.category] ||= {};
      groups[row.category][row.event] ||= [];
      groups[row.category][row.event].push(row);
      return groups;
    }, {});
  }

  function csvForCompetition(comp) {
    const rows = exportRows(comp);
    const headers = ['Catégorie', 'Sexe', 'Épreuve', 'Classement', 'Médaille', 'Athlète', 'Tour', 'Performance', 'Points', 'Record personnel', 'Record club'];
    const values = rows.map(r => [r.category, r.sex === 'F' ? 'Fille' : 'Garçon', r.event, r.rank || '', medalText(r.rank), r.athlete, r.round || '', r.performance, r.points ?? '', r.pb ? 'Oui' : '', r.clubRecord ? 'Oui' : '']);
    const quote = value => `"${String(value ?? '').replace(/"/g, '""')}"`;
    return '\ufeff' + [headers, ...values].map(row => row.map(quote).join(';')).join('\r\n');
  }

  function downloadBlob(content, filename, type) {
    const blob = content instanceof Blob ? content : new Blob([content], { type });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return blob;
  }

  function safeFilename(text) {
    return String(text || 'resultats').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase();
  }

  function saveAthlete(id) {
    const firstName = document.querySelector('#athlete-first').value.trim();
    const lastName = document.querySelector('#athlete-last').value.trim();
    const error = document.querySelector('#form-error');
    if (!firstName || !lastName) { error.textContent = 'Le prénom et le nom sont obligatoires.'; return; }
    const athlete = { id: id || uid('athlete'), firstName, lastName, category: document.querySelector('#athlete-category').value, sex: document.querySelector('#athlete-sex').value };
    const index = state.athletes.findIndex(a => a.id === id);
    if (index >= 0) state.athletes[index] = athlete; else state.athletes.push(athlete);
    saveState(); closeModal(); render(); toast('Athlète enregistré');
  }

  function deleteAthlete(id) {
    const athlete = state.athletes.find(a => a.id === id);
    if (!athlete || !confirm(`Supprimer ${athleteName(athlete)} et ses résultats ?`)) return;
    state.athletes = state.athletes.filter(a => a.id !== id);
    state.competitions.forEach(comp => {
      comp.participants = (comp.participants || []).filter(p => p.athleteId !== id);
      comp.results = (comp.results || []).filter(r => r.athleteId !== id);
    });
    saveState(); render(); toast('Athlète supprimé');
  }

  function saveCompetition(id) {
    const name = document.querySelector('#comp-name').value.trim();
    const date = document.querySelector('#comp-date').value;
    const location = document.querySelector('#comp-location').value.trim();
    const eventIds = [...document.querySelectorAll('.comp-event:checked')].map(input => input.value);
    const error = document.querySelector('#form-error');
    if (!name || !date || !location) { error.textContent = 'Le nom, la date et le lieu sont obligatoires.'; return; }
    if (!eventIds.length) { error.textContent = 'Sélectionnez au moins une épreuve.'; return; }
    const existing = state.competitions.find(c => c.id === id);
    const comp = {
      id: id || uid('competition'), name, date, location,
      venueType: document.querySelector('#comp-type').value,
      format: document.querySelector('#comp-format').value,
      eventIds,
      participants: (existing?.participants || []).map(p => ({ ...p, eventIds: (p.eventIds || []).filter(eventId => eventIds.includes(eventId)) })),
      results: (existing?.results || []).filter(r => eventIds.includes(r.eventId))
    };
    const index = state.competitions.findIndex(c => c.id === id);
    if (index >= 0) state.competitions[index] = comp; else state.competitions.unshift(comp);
    saveState(); closeModal(); activeCompetitionId = comp.id; route = 'competitions'; competitionTab = 'prepare'; render(); toast('Compétition enregistrée');
  }

  function deleteCompetition(id) {
    const comp = state.competitions.find(c => c.id === id);
    if (!comp || !confirm(`Supprimer « ${comp.name} » et tous ses résultats ?`)) return;
    state.competitions = state.competitions.filter(c => c.id !== id);
    saveState(); closeModal(); activeCompetitionId = null; route = 'competitions'; render(); toast('Compétition supprimée');
  }

  function saveCustomEvent() {
    const name = document.querySelector('#custom-name').value.trim();
    if (!name) { toast('Indiquez le nom de l’épreuve'); return; }
    const customEvent = { id: uid('custom'), name, kind: document.querySelector('#custom-kind').value, unit: document.querySelector('#custom-unit').value };
    state.customEvents.push(customEvent);
    const draft = pendingCompetitionDraft || {};
    draft.eventIds = [...new Set([...(draft.eventIds || []), customEvent.id])];
    pendingCompetitionDraft = null;
    saveState(); closeModal(); toast('Épreuve ajoutée');
    setTimeout(() => renderCompetitionForm(draft), 50);
  }

  function toggleParticipant(comp, athleteId, selected) {
    comp.participants ||= [];
    if (selected) {
      if (!comp.participants.some(p => p.athleteId === athleteId)) comp.participants.push({ athleteId, eventIds: [] });
    } else {
      comp.participants = comp.participants.filter(p => p.athleteId !== athleteId);
    }
    saveState(); render();
  }

  function toggleParticipantEvent(comp, athleteId, eventId) {
    const participant = comp.participants.find(p => p.athleteId === athleteId);
    if (!participant) return;
    participant.eventIds ||= [];
    participant.eventIds = participant.eventIds.includes(eventId) ? participant.eventIds.filter(id => id !== eventId) : [...participant.eventIds, eventId];
    saveState(); render();
  }

  function saveResult(dataset) {
    const comp = state.competitions.find(c => c.id === dataset.compId);
    const athlete = state.athletes.find(a => a.id === dataset.athleteId);
    const performance = document.querySelector('#result-performance').value.trim();
    const error = document.querySelector('#form-error');
    if (!performance || parsePerformance(performance, dataset.eventId) == null) { error.textContent = 'Saisissez une performance valide.'; return; }
    const rankValue = document.querySelector('#result-rank').value;
    const result = {
      id: dataset.resultId || uid('result'), athleteId: dataset.athleteId, eventId: dataset.eventId,
      round: document.querySelector('#result-round').value, performance,
      rank: rankValue ? Number(rankValue) : null,
      pb: document.querySelector('#result-pb').checked,
      clubRecord: document.querySelector('#result-club').checked,
      points: scoreFor(athlete, dataset.eventId, performance),
      updatedAt: new Date().toISOString()
    };
    comp.results ||= [];
    const index = comp.results.findIndex(r => r.id === dataset.resultId);
    if (index >= 0) comp.results[index] = result; else comp.results.push(result);
    saveState(); closeModal(); render(); toast(`Performance enregistrée${result.points != null ? ` · ${result.points} pts` : ''}`);
  }

  function deleteResult(compId, resultId) {
    const comp = state.competitions.find(c => c.id === compId);
    if (!comp || !confirm('Supprimer cette performance ?')) return;
    comp.results = (comp.results || []).filter(r => r.id !== resultId);
    saveState(); closeModal(); render(); toast('Performance supprimée');
  }

  function exportBackup() {
    const payload = JSON.stringify({ app: 'Athlé Compétition', exportedAt: new Date().toISOString(), data: state }, null, 2);
    downloadBlob(payload, `athle-competition-sauvegarde-${new Date().toISOString().slice(0,10)}.json`, 'application/json');
    toast('Sauvegarde téléchargée');
  }

  function importBackup(file) {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(reader.result);
        const imported = parsed.data || parsed;
        if (!Array.isArray(imported.athletes) || !Array.isArray(imported.competitions)) throw new Error('Format invalide');
        if (!confirm(`Restaurer ${imported.athletes.length} athlète(s) et ${imported.competitions.length} compétition(s) ?`)) return;
        state = { ...blankState(), ...imported, customEvents: imported.customEvents || [] };
        saveState(); activeCompetitionId = null; route = 'dashboard'; render(); toast('Sauvegarde restaurée');
      } catch (error) { toast('Fichier de sauvegarde invalide'); }
      importFile.value = '';
    };
    reader.readAsText(file);
  }

  function renderBulkImportForm() {
    openModal('Import en masse', 'CSV OU JSON', `
      <div class="notice">Importez une liste d’athlètes en CSV/JSON ou un jeu complet comprenant athlètes et compétitions. L’import sera ensuite synchronisé avec le club connecté.</div>
      <div class="form-grid" style="margin-top:16px">
        <div class="field"><label for="bulk-mode">Mode d’import</label><select id="bulk-mode"><option value="merge">Ajouter et mettre à jour sans supprimer</option><option value="replace">Remplacer toutes les données actuelles</option></select></div>
        <div class="card example-card"><h3>Fichiers exemples</h3><p class="muted small">CSV utilise les colonnes prénom, nom, catégorie et sexe. JSON accepte aussi les compétitions.</p><div class="badges"><a class="badge" href="./examples/athletes-import.csv" download>Exemple CSV</a><a class="badge" href="./examples/athletes-import.json" download>Exemple JSON</a><a class="badge orange" href="./examples/import-complet.json" download>Exemple complet</a></div></div>
        <div class="notice warning"><strong>Catégories :</strong> EA, PO, BE, MI, CA, JU, ES, SE ou MA. <strong>Sexe :</strong> F/M ou Fille/Garçon.</div>
      </div>
      <div class="form-actions"><button class="button ghost" type="button" data-action="close-modal">Annuler</button><button class="button primary" type="button" data-action="choose-bulk-file">Choisir le fichier</button></div>`);
  }

  function normalizeHeader(value) {
    return String(value || '').trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
  }

  function parseCsv(text) {
    const cleanText = text.replace(/^\ufeff/, '');
    const firstLine = cleanText.split(/\r?\n/, 1)[0];
    const delimiter = (firstLine.match(/;/g) || []).length >= (firstLine.match(/,/g) || []).length ? ';' : ',';
    const rows = [];
    let row = [], cell = '', quoted = false;
    for (let i = 0; i < cleanText.length; i++) {
      const char = cleanText[i];
      if (char === '"') {
        if (quoted && cleanText[i + 1] === '"') { cell += '"'; i++; }
        else quoted = !quoted;
      } else if (char === delimiter && !quoted) { row.push(cell); cell = ''; }
      else if ((char === '\n' || char === '\r') && !quoted) {
        if (char === '\r' && cleanText[i + 1] === '\n') i++;
        row.push(cell); cell = '';
        if (row.some(value => String(value).trim())) rows.push(row);
        row = [];
      } else cell += char;
    }
    row.push(cell); if (row.some(value => String(value).trim())) rows.push(row);
    if (rows.length < 2) throw new Error('Le CSV doit contenir une ligne d’en-têtes et au moins un athlète.');
    const headers = rows[0].map(normalizeHeader);
    return rows.slice(1).map((values, index) => ({
      __line: index + 2,
      ...Object.fromEntries(headers.map((header, column) => [header, values[column] ?? '']))
    }));
  }

  function normalizeCategory(value) {
    const key = normalizeHeader(value).toUpperCase();
    const aliases = { EVEILATHLETIQUE: 'EA', EVEIL: 'EA', POUSSIN: 'PO', POUSSINE: 'PO', BENJAMIN: 'BE', BENJAMINE: 'BE', MINIME: 'MI', CADET: 'CA', CADETTE: 'CA', JUNIOR: 'JU', ESPOIR: 'ES', SENIOR: 'SE', MASTER: 'MA' };
    return CATEGORY_LABELS[key] ? key : aliases[key] || '';
  }

  function normalizeSex(value) {
    const key = normalizeHeader(value);
    if (['f', 'fille', 'femme', 'female'].includes(key)) return 'F';
    if (['m', 'garcon', 'homme', 'male'].includes(key)) return 'M';
    return '';
  }

  function normalizeImportedAthlete(raw, line = '') {
    const firstName = String(raw.firstName ?? raw.firstname ?? raw.prenom ?? '').trim();
    const lastName = String(raw.lastName ?? raw.lastname ?? raw.nom ?? '').trim();
    const category = normalizeCategory(raw.category ?? raw.categorie);
    const sex = normalizeSex(raw.sex ?? raw.sexe);
    if (!firstName || !lastName || !category || !sex) throw new Error(`${line ? `Ligne ${line} : ` : ''}athlète invalide (prénom, nom, catégorie ou sexe).`);
    return { id: String(raw.id || uid('athlete')), firstName, lastName, category, sex };
  }

  function athleteImportKey(athlete) {
    return `${athlete.firstName}|${athlete.lastName}|${athlete.category}|${athlete.sex}`.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  }

  function mergeById(existing, incoming) {
    const map = new Map(existing.map(item => [item.id, item]));
    incoming.forEach(item => map.set(item.id, item));
    return [...map.values()];
  }

  function processBulkImport(file, mode) {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const text = String(reader.result || '');
        const isJson = file.name.toLowerCase().endsWith('.json') || /^[\s\ufeff]*[\[{]/.test(text);
        let payload;
        if (isJson) {
          const parsed = JSON.parse(text.replace(/^\ufeff/, ''));
          payload = parsed.data || (Array.isArray(parsed) ? { athletes: parsed } : parsed);
        } else {
          payload = { athletes: parseCsv(text) };
        }
        if (!Array.isArray(payload.athletes)) throw new Error('Le fichier doit contenir une liste « athletes ».');
        const importedAthletes = payload.athletes.map(raw => normalizeImportedAthlete(raw, raw.__line));
        const unique = new Map(); importedAthletes.forEach(a => unique.set(athleteImportKey(a), a));
        const dedupedAthletes = [...unique.values()];
        let importedCompetitions = Array.isArray(payload.competitions) ? payload.competitions.map(comp => ({
          id: String(comp.id || uid('competition')),
          name: String(comp.name || comp.nom || '').trim(),
          date: String(comp.date || ''), location: String(comp.location || comp.lieu || '').trim(),
          venueType: ['Salle','Piste','Cross'].includes(comp.venueType || comp.type) ? (comp.venueType || comp.type) : 'Piste',
          format: ['triathlon','individual'].includes(comp.format) ? comp.format : 'individual',
          eventIds: Array.isArray(comp.eventIds) ? comp.eventIds : [],
          participants: Array.isArray(comp.participants) ? comp.participants : [],
          results: Array.isArray(comp.results) ? comp.results : []
        })) : [];
        const importedEvents = Array.isArray(payload.customEvents) ? payload.customEvents : [];
        if (mode === 'replace') {
          state = { ...blankState(), clubName: String(payload.clubName || state.clubName || ''), athletes: dedupedAthletes, competitions: importedCompetitions, customEvents: importedEvents };
        } else {
          const existingKeys = new Map(state.athletes.map(a => [athleteImportKey(a), a]));
          const athleteIdMap = new Map();
          dedupedAthletes.forEach(a => {
            const old = existingKeys.get(athleteImportKey(a));
            const merged = old ? { ...old, ...a, id: old.id } : a;
            existingKeys.set(athleteImportKey(a), merged);
            athleteIdMap.set(a.id, merged.id);
          });
          importedCompetitions = importedCompetitions.map(comp => ({
            ...comp,
            participants: comp.participants.map(participant => ({ ...participant, athleteId: athleteIdMap.get(participant.athleteId) || participant.athleteId })),
            results: comp.results.map(result => ({ ...result, athleteId: athleteIdMap.get(result.athleteId) || result.athleteId }))
          }));
          state.athletes = [...existingKeys.values()];
          state.competitions = mergeById(state.competitions, importedCompetitions);
          state.customEvents = mergeById(state.customEvents, importedEvents);
          if (payload.clubName) state.clubName = String(payload.clubName);
        }
        saveState(); closeModal(); route = 'athletes'; render();
        toast(`${dedupedAthletes.length} athlète(s) importé(s)${importedCompetitions.length ? ` · ${importedCompetitions.length} compétition(s)` : ''}`);
      } catch (error) {
        toast(error.message || 'Import impossible');
      }
      bulkImportFile.value = '';
    };
    reader.readAsText(file);
  }

  async function shareResults(comp) {
    const csv = csvForCompetition(comp);
    const filename = `${safeFilename(comp.name)}-resultats.csv`;
    const file = new File([csv], filename, { type: 'text/csv;charset=utf-8' });
    const rows = exportRows(comp);
    const text = `${comp.name} · ${formatDate(comp.date)} · ${rows.length} résultat${rows.length > 1 ? 's' : ''}`;
    try {
      if (navigator.canShare?.({ files: [file] })) await navigator.share({ title: `Résultats ${comp.name}`, text, files: [file] });
      else if (navigator.share) await navigator.share({ title: `Résultats ${comp.name}`, text });
      else {
        await navigator.clipboard.writeText(text);
        downloadBlob(csv, filename, 'text/csv;charset=utf-8');
        toast('Résumé copié et tableau téléchargé');
      }
    } catch (error) {
      if (error.name !== 'AbortError') toast('Partage impossible sur cet appareil');
    }
  }

  function bindDynamicInputs() {
    const search = document.querySelector('#athlete-search');
    search?.addEventListener('input', event => { athleteSearch = event.target.value; render(); requestAnimationFrame(() => { const next = document.querySelector('#athlete-search'); next?.focus(); next?.setSelectionRange(athleteSearch.length, athleteSearch.length); }); });
    document.querySelector('#export-competition')?.addEventListener('change', event => { exportCompetitionId = event.target.value; render(); });
  }

  document.addEventListener('click', event => {
    const routeLink = event.target.closest('[data-route-link]');
    if (routeLink) { route = routeLink.dataset.routeLink; activeCompetitionId = null; render(); return; }
    const target = event.target.closest('[data-action]');
    if (!target) return;
    const action = target.dataset.action;
    const comp = state.competitions.find(c => c.id === (target.dataset.id || activeCompetitionId));

    if (action === 'add-athlete') renderAthleteForm();
    else if (action === 'edit-athlete') renderAthleteForm(state.athletes.find(a => a.id === target.dataset.id));
    else if (action === 'save-athlete') saveAthlete(target.dataset.id);
    else if (action === 'delete-athlete') deleteAthlete(target.dataset.id);
    else if (action === 'filter-athletes') { athleteCategoryFilter = target.dataset.category; render(); }
    else if (action === 'add-competition') renderCompetitionForm();
    else if (action === 'edit-competition') renderCompetitionForm(state.competitions.find(c => c.id === target.dataset.id));
    else if (action === 'save-competition') saveCompetition(target.dataset.id);
    else if (action === 'delete-competition') deleteCompetition(target.dataset.id);
    else if (action === 'add-custom-event') { pendingCompetitionDraft = captureCompetitionDraft(target.dataset.compId); renderCustomEventForm(); }
    else if (action === 'save-custom-event') saveCustomEvent();
    else if (action === 'close-modal') closeModal();
    else if (action === 'open-competition') { activeCompetitionId = target.dataset.id; route = 'competitions'; competitionTab = 'prepare'; render(); }
    else if (action === 'back-competitions') { activeCompetitionId = null; route = 'competitions'; render(); }
    else if (action === 'competition-tab') { competitionTab = target.dataset.tab; render(); }
    else if (action === 'go-prepare') { competitionTab = 'prepare'; render(); }
    else if (action === 'toggle-participant') toggleParticipant(comp, target.dataset.athleteId, target.checked);
    else if (action === 'toggle-participant-event') toggleParticipantEvent(comp, target.dataset.athleteId, target.dataset.eventId);
    else if (action === 'add-result') {
      const c = state.competitions.find(x => x.id === target.dataset.compId);
      renderResultForm(c, state.athletes.find(a => a.id === target.dataset.athleteId), getEvent(target.dataset.eventId));
    }
    else if (action === 'edit-result') {
      const c = state.competitions.find(x => x.id === target.dataset.compId);
      const result = c.results.find(r => r.id === target.dataset.resultId);
      renderResultForm(c, state.athletes.find(a => a.id === result.athleteId), getEvent(result.eventId), result);
    }
    else if (action === 'save-result') saveResult(target.dataset);
    else if (action === 'delete-result') deleteResult(target.dataset.compId, target.dataset.resultId);
    else if (action === 'competition-export') { exportCompetitionId = target.dataset.id; activeCompetitionId = null; route = 'exports'; render(); }
    else if (action === 'export-csv') {
      const c = state.competitions.find(x => x.id === target.dataset.id);
      downloadBlob(csvForCompetition(c), `${safeFilename(c.name)}-resultats.csv`, 'text/csv;charset=utf-8'); toast('Tableau CSV téléchargé');
    }
    else if (action === 'share-results') shareResults(state.competitions.find(x => x.id === target.dataset.id));
    else if (action === 'print-export' || action === 'print-summary') window.print();
    else if (action === 'backup-export') exportBackup();
    else if (action === 'backup-import') importFile.click();
    else if (action === 'open-bulk-import') renderBulkImportForm();
    else if (action === 'choose-bulk-file') { pendingBulkImportMode = document.querySelector('#bulk-mode').value; bulkImportFile.click(); }
    else if (action === 'create-club') renderClubConnectionForm('create');
    else if (action === 'join-club') renderClubConnectionForm('join');
    else if (action === 'connect-club') connectClub(target.dataset.mode);
    else if (action === 'sync-now') { if (syncConfig) { syncConfig.pending = true; saveSyncConfig(); cloudSave(false, false); } }
    else if (action === 'pull-cloud') cloudLoad({ silent: false, confirmReplace: true });
    else if (action === 'disconnect-club') disconnectClub();
    else if (action === 'show-conflict') syncConflict ? renderConflictModal() : cloudLoad({ silent: false, confirmReplace: false });
    else if (action === 'resolve-conflict') resolveConflict(target.dataset.choice === 'remote');
  });

  document.querySelector('.bottom-nav').addEventListener('click', event => {
    const button = event.target.closest('[data-route]');
    if (!button) return;
    route = button.dataset.route;
    activeCompetitionId = null;
    render();
  });

  modal.addEventListener('click', event => {
    if (event.target === modal) closeModal();
  });
  modal.addEventListener('close', () => {
    if (!pendingCompetitionDraft) return;
    const draft = pendingCompetitionDraft;
    pendingCompetitionDraft = null;
    setTimeout(() => renderCompetitionForm(draft), 50);
  });
  modalFrame.addEventListener('submit', event => event.preventDefault());
  importFile.addEventListener('change', event => event.target.files[0] && importBackup(event.target.files[0]));
  bulkImportFile.addEventListener('change', event => event.target.files[0] && processBulkImport(event.target.files[0], pendingBulkImportMode));

  window.addEventListener('online', () => {
    if (!syncConfig) return;
    syncConfig.status = syncConfig.pending ? 'pending' : 'idle'; saveSyncConfig();
    if (syncConfig.pending) scheduleCloudSave(); else cloudLoad({ silent: true });
    if (route === 'dashboard') render();
  });
  window.addEventListener('offline', () => {
    if (!syncConfig) return;
    syncConfig.status = 'offline'; saveSyncConfig();
    if (route === 'dashboard') render();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && syncConfig && !syncConfig.pending && navigator.onLine && !modal.open) {
      cloudLoad({ silent: true });
    }
  });

  window.addEventListener('beforeinstallprompt', event => {
    event.preventDefault();
    deferredInstallPrompt = event;
    installButton.classList.remove('hidden');
  });
  installButton.addEventListener('click', async () => {
    if (!deferredInstallPrompt) { toast('Utilisez « Ajouter à l’écran d’accueil » dans le menu du navigateur.'); return; }
    deferredInstallPrompt.prompt();
    await deferredInstallPrompt.userChoice;
    deferredInstallPrompt = null;
    installButton.classList.add('hidden');
  });
  window.addEventListener('appinstalled', () => { installButton.classList.add('hidden'); toast('Application installée'); });

  async function init() {
    try {
      const response = await fetch('./data/points.json');
      if (!response.ok) throw new Error('Barèmes indisponibles');
      pointsData = await response.json();
    } catch (error) {
      console.error(error);
      app.innerHTML = `<div class="card empty"><div class="empty-symbol">!</div><h2>Barèmes indisponibles</h2><p>Rechargez l’application une fois connecté afin d’activer le calcul des points.</p><button class="button primary" onclick="location.reload()">Réessayer</button></div>`;
      return;
    }
    render();
    if (syncConfig) {
      if (!navigator.onLine) { syncConfig.status = 'offline'; saveSyncConfig(); render(); }
      else if (syncConfig.pending) await cloudSave(false, true);
      else await cloudLoad({ silent: true });
    }
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(console.error);
  }

  // Expose deterministic helpers for automated smoke tests without affecting the UI.
  window.__athleTest = { parsePerformance, rawThreshold, scoreFor, categoryKey, parseCsv, normalizeImportedAthlete, normalizeCategory, normalizeSex };
  init();
})();
