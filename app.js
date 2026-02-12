/* ============================================
   STITCH CONTROL PANEL — Application Logic
   ============================================ */

class StitchAPI {
    constructor() {
        this.endpoint = 'https://stitch.googleapis.com/mcp';
        this.apiKey = '';
        this.requestId = 0;
    }

    setApiKey(key) {
        this.apiKey = key;
    }

    async call(method, params = {}) {
        if (!this.apiKey) {
            throw new Error('API ключ не установлен');
        }

        this.requestId++;
        const body = {
            jsonrpc: '2.0',
            id: this.requestId,
            method: method,
            params: params
        };

        const response = await fetch(this.endpoint, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-Goog-Api-Key': this.apiKey
            },
            body: JSON.stringify(body)
        });

        if (!response.ok) {
            const errorText = await response.text();
            throw new Error(`HTTP ${response.status}: ${errorText}`);
        }

        const data = await response.json();
        if (data.error) {
            throw new Error(data.error.message || JSON.stringify(data.error));
        }

        return data.result;
    }

    async initialize() {
        return this.call('initialize', {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: {
                name: 'StitchPanel',
                version: '1.0.0'
            }
        });
    }

    async listTools() {
        return this.call('tools/list');
    }

    async callTool(name, args = {}) {
        return this.call('tools/call', {
            name: name,
            arguments: args
        });
    }

    async listProjects() {
        return this.callTool('list_projects');
    }

    async getProject(projectName) {
        return this.callTool('get_project', { name: projectName });
    }

    async createProject(displayName) {
        return this.callTool('create_project', { display_name: displayName });
    }

    async listScreens(projectName) {
        return this.callTool('list_screens', { parent: projectName });
    }

    async getScreen(screenName) {
        return this.callTool('get_screen', { name: screenName });
    }

    async generateScreenFromText(projectName, prompt, model = 'GEMINI_3_FLASH') {
        return this.callTool('generate_screen_from_text', {
            project: projectName,
            prompt: prompt,
            model: model
        });
    }

    async editScreens(projectName, screenNames, prompt) {
        return this.callTool('edit_screens', {
            project: projectName,
            screens: screenNames,
            prompt: prompt
        });
    }

    async generateVariants(projectName, screenNames, prompt) {
        return this.callTool('generate_variants', {
            project: projectName,
            screens: screenNames,
            prompt: prompt
        });
    }
}

/* ============================================
   HIGGSFIELD API
   ============================================ */

class HiggsFieldAPI {
    constructor() {
        this.baseUrl = 'https://platform.higgsfield.ai';
        this.keyId = '';
        this.keySecret = '';
    }

    setCredentials(keyId, keySecret) {
        this.keyId = keyId;
        this.keySecret = keySecret;
    }

    getAuthHeader() {
        return `Key ${this.keyId}:${this.keySecret}`;
    }

    async request(endpoint, body) {
        if (!this.keyId || !this.keySecret) {
            throw new Error('Higgsfield API ключи не установлены');
        }

        const response = await fetch(`${this.baseUrl}${endpoint}`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': this.getAuthHeader()
            },
            body: JSON.stringify(body)
        });

        if (!response.ok) {
            const errorText = await response.text();
            throw new Error(`HTTP ${response.status}: ${errorText || 'Ошибка запроса'}`);
        }

        return await response.json();
    }

    async textToImage(prompt, model = 'flux-pro/kontext/max') {
        return this.request(`/${model}/text-to-image`, {
            input: {
                prompt: prompt,
                aspect_ratio: '1:1',
                safety_tolerance: 2
            }
        });
    }

    async imageToVideo(imageUrl, prompt = '', model = 'dop-turbo') {
        return this.request('/v1/image2video/dop', {
            input: {
                model: model,
                prompt: prompt,
                input_images: [{
                    type: 'image_url',
                    image_url: imageUrl
                }]
            }
        });
    }

    async checkStatus(requestId) {
        const response = await fetch(`${this.baseUrl}/requests/${requestId}/status`, {
            headers: {
                'Authorization': this.getAuthHeader()
            }
        });

        if (!response.ok) {
            throw new Error(`HTTP ${response.status}`);
        }

        return await response.json();
    }
}

/* ============================================
   APP CONTROLLER
   ============================================ */

class App {
    constructor() {
        this.api = new StitchAPI();
        this.hfApi = new HiggsFieldAPI();
        this.projects = [];
        this.currentProjectName = '';
        this.isGenerating = false;
        this.isHfGenerating = false;
        this._lastHfMediaUrl = '';

        this.init();
    }

    init() {
        this.loadSettings();
        this.bindEvents();
        this.checkConnection();
    }

    /* --- Settings --- */

    loadSettings() {
        const savedKey = localStorage.getItem('stitch_api_key');
        if (savedKey) {
            this.api.setApiKey(savedKey);
            document.getElementById('api-key-input').value = savedKey;
        }

        // Higgsfield
        const hfKeyId = localStorage.getItem('hf_key_id');
        const hfKeySecret = localStorage.getItem('hf_key_secret');
        if (hfKeyId && hfKeySecret) {
            this.hfApi.setCredentials(hfKeyId, hfKeySecret);
            document.getElementById('hf-key-id').value = hfKeyId;
            document.getElementById('hf-key-secret').value = hfKeySecret;
        }
    }

    saveSettings() {
        const key = document.getElementById('api-key-input').value.trim();
        if (key) {
            this.api.setApiKey(key);
            localStorage.setItem('stitch_api_key', key);
        }

        // Higgsfield
        const hfId = document.getElementById('hf-key-id').value.trim();
        const hfSecret = document.getElementById('hf-key-secret').value.trim();
        if (hfId && hfSecret) {
            this.hfApi.setCredentials(hfId, hfSecret);
            localStorage.setItem('hf_key_id', hfId);
            localStorage.setItem('hf_key_secret', hfSecret);
        }

        this.showToast('Все настройки сохранены', 'success');
        this.checkConnection();
    }

    /* --- Connection --- */

    async checkConnection() {
        const dot = document.getElementById('status-dot');
        const text = document.getElementById('status-text');

        if (!this.api.apiKey) {
            dot.className = 'status-dot error';
            text.textContent = 'Нет ключа';
            return false;
        }

        dot.className = 'status-dot';
        text.textContent = 'Подключение...';

        try {
            const result = await this.api.initialize();
            dot.className = 'status-dot connected';
            text.textContent = 'Подключено';
            this.loadProjects();
            return true;
        } catch (err) {
            dot.className = 'status-dot error';
            text.textContent = 'Ошибка';
            console.error('Connection error:', err);
            return false;
        }
    }

    async testConnection() {
        const infoEl = document.getElementById('connection-info');
        infoEl.className = 'connection-info visible';
        infoEl.textContent = 'Проверка подключения...';

        try {
            const result = await this.api.initialize();
            infoEl.className = 'connection-info visible success';
            infoEl.textContent = `✅ Подключение успешно!\n\nСервер: ${result.serverInfo?.name || 'N/A'}\nВерсия: ${result.serverInfo?.version || 'N/A'}\nПротокол: ${result.protocolVersion || 'N/A'}`;

            // Also get tools list
            try {
                const tools = await this.api.listTools();
                const toolNames = tools.tools.map(t => `  • ${t.name}`).join('\n');
                infoEl.textContent += `\n\nДоступные инструменты:\n${toolNames}`;
            } catch (e) { /* ignore */ }

            this.showToast('Подключение к Stitch API работает!', 'success');
        } catch (err) {
            infoEl.className = 'connection-info visible error';
            infoEl.textContent = `❌ Ошибка подключения:\n${err.message}`;
            this.showToast('Ошибка подключения', 'error');
        }
    }

    /* --- Projects --- */

    async loadProjects() {
        try {
            const result = await this.api.listProjects();
            this.parseProjectsResponse(result);
        } catch (err) {
            console.error('Failed to load projects:', err);
            this.showToast('Не удалось загрузить проекты', 'error');
        }
    }

    parseProjectsResponse(result) {
        // MCP tool returns content array
        if (result && result.content) {
            const textContent = result.content.find(c => c.type === 'text');
            if (textContent) {
                try {
                    const parsed = JSON.parse(textContent.text);
                    if (parsed.projects) {
                        this.projects = parsed.projects;
                    } else if (Array.isArray(parsed)) {
                        this.projects = parsed;
                    } else {
                        this.projects = [parsed];
                    }
                } catch (e) {
                    // Maybe it's not JSON, just display raw
                    this.projects = [];
                    console.log('Projects response:', textContent.text);
                }
            }
        }

        this.renderProjectsList();
        this.populateProjectSelects();
    }

    renderProjectsList() {
        const grid = document.getElementById('projects-grid');

        if (this.projects.length === 0) {
            grid.innerHTML = `
                <div class="empty-state">
                    <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1" opacity="0.3">
                        <path d="M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z"/>
                    </svg>
                    <p>Проекты не найдены</p>
                    <button class="btn btn-primary btn-sm" onclick="app.showCreateProject()">Создать проект</button>
                </div>`;
            return;
        }

        grid.innerHTML = this.projects.map(project => {
            const name = project.displayName || project.display_name || project.name || 'Без названия';
            const id = project.name || project.projectId || '';
            const shortId = id.split('/').pop() || id;
            return `
                <div class="project-card glass-card" data-project="${id}" onclick="app.selectProject('${id}')">
                    <h3>${this.escapeHtml(name)}</h3>
                    <div class="project-id">${shortId}</div>
                    <div class="project-meta">
                        <span>Проект Stitch</span>
                        <span class="project-screens-count">
                            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                <rect x="2" y="3" width="20" height="14" rx="2"/>
                                <path d="M8 21h8M12 17v4"/>
                            </svg>
                            Экраны →
                        </span>
                    </div>
                </div>`;
        }).join('');
    }

    populateProjectSelects() {
        const selects = [
            document.getElementById('project-select'),
            document.getElementById('screens-project-select')
        ];

        selects.forEach(select => {
            if (!select) return;
            const currentVal = select.value;
            select.innerHTML = '<option value="">Выберите проект...</option>';
            this.projects.forEach(project => {
                const name = project.displayName || project.display_name || project.name || 'Без названия';
                const id = project.name || '';
                const opt = document.createElement('option');
                opt.value = id;
                opt.textContent = name;
                select.appendChild(opt);
            });
            if (currentVal) select.value = currentVal;
        });
    }

    selectProject(projectName) {
        // Switch to screens tab and load screens
        this.currentProjectName = projectName;
        document.getElementById('screens-project-select').value = projectName;
        this.switchTab('screens');
        this.loadScreens(projectName);
    }

    async createProject(displayName) {
        try {
            this.showToast('Создание проекта...', 'info');
            const result = await this.api.createProject(displayName);
            this.showToast(`Проект "${displayName}" создан!`, 'success');
            await this.loadProjects();
            this.hideModal('modal-create-project');
        } catch (err) {
            this.showToast(`Ошибка: ${err.message}`, 'error');
        }
    }

    /* --- Screens --- */

    async loadScreens(projectName) {
        if (!projectName) return;

        const grid = document.getElementById('screens-grid');
        grid.innerHTML = `
            <div class="loading-skeleton">
                <div class="skeleton-card"></div>
                <div class="skeleton-card"></div>
            </div>`;

        try {
            const result = await this.api.listScreens(projectName);
            this.renderScreensList(result);
        } catch (err) {
            grid.innerHTML = `<div class="empty-state"><p>Ошибка загрузки: ${this.escapeHtml(err.message)}</p></div>`;
        }
    }

    renderScreensList(result) {
        const grid = document.getElementById('screens-grid');
        let screens = [];

        if (result && result.content) {
            const textContent = result.content.find(c => c.type === 'text');
            if (textContent) {
                try {
                    const parsed = JSON.parse(textContent.text);
                    screens = parsed.screens || parsed || [];
                    if (!Array.isArray(screens)) screens = [screens];
                } catch (e) {
                    grid.innerHTML = `<div class="empty-state"><p>${this.escapeHtml(textContent.text)}</p></div>`;
                    return;
                }
            }
        }

        if (screens.length === 0) {
            grid.innerHTML = `
                <div class="empty-state">
                    <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1" opacity="0.3">
                        <rect x="2" y="3" width="20" height="14" rx="2"/>
                        <path d="M8 21h8M12 17v4"/>
                    </svg>
                    <p>Экраны не найдены. Сгенерируйте первый!</p>
                </div>`;
            return;
        }

        grid.innerHTML = screens.map(screen => {
            const name = screen.displayName || screen.display_name || screen.name || 'Экран';
            const id = screen.name || screen.screenId || '';
            const shortId = id.split('/').pop() || id;
            const imageUrl = screen.thumbnailUri || screen.thumbnail_uri || '';

            return `
                <div class="screen-card glass-card" data-screen="${id}">
                    <div class="screen-preview">
                        ${imageUrl
                    ? `<img src="${imageUrl}" alt="${this.escapeHtml(name)}" loading="lazy">`
                    : `<svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1" opacity="0.2">
                                <rect x="2" y="3" width="20" height="14" rx="2"/>
                                <path d="M8 21h8M12 17v4"/>
                              </svg>`
                }
                    </div>
                    <div class="screen-info">
                        <div class="screen-name">${this.escapeHtml(name)}</div>
                        <div class="screen-id">${shortId}</div>
                    </div>
                </div>`;
        }).join('');
    }

    /* --- Generation --- */

    async generateDesign() {
        if (this.isGenerating) return;

        const projectSelect = document.getElementById('project-select');
        const promptInput = document.getElementById('prompt-input');
        const modelInput = document.querySelector('input[name="model"]:checked');

        const projectName = projectSelect.value;
        const prompt = promptInput.value.trim();
        const model = modelInput?.value || 'GEMINI_3_FLASH';

        if (!projectName) {
            this.showToast('Выберите проект', 'error');
            return;
        }

        if (!prompt) {
            this.showToast('Введите описание дизайна', 'error');
            return;
        }

        this.isGenerating = true;
        this.showGenerationProgress(true);

        const btn = document.getElementById('btn-generate');
        btn.disabled = true;
        btn.innerHTML = `
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" class="spin">
                <path d="M21 12a9 9 0 11-6.219-8.56"/>
            </svg>
            Генерация...`;

        try {
            // Step progression
            this.setProgressStep(1);
            await this.sleep(500);
            this.setProgressStep(2);

            const result = await this.api.generateScreenFromText(projectName, prompt, model);

            this.setProgressStep(3);
            await this.sleep(500);
            this.setProgressStep(4);
            await this.sleep(500);

            this.handleGenerationResult(result);
            this.showToast('Дизайн успешно сгенерирован! 🎉', 'success');
        } catch (err) {
            console.error('Generation error:', err);
            this.showToast(`Ошибка генерации: ${err.message}`, 'error');
            this.showGenerationProgress(false);
        } finally {
            this.isGenerating = false;
            btn.disabled = false;
            btn.innerHTML = `
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z"/>
                </svg>
                Сгенерировать дизайн`;
        }
    }

    handleGenerationResult(result) {
        this.showGenerationProgress(false);

        if (result && result.content) {
            let htmlContent = '';
            let textMessage = '';

            for (const item of result.content) {
                if (item.type === 'text') {
                    try {
                        const parsed = JSON.parse(item.text);
                        // Check for output components with HTML
                        if (parsed.outputComponents) {
                            for (const comp of parsed.outputComponents) {
                                if (comp.html) htmlContent = comp.html;
                                if (comp.htmlUrl || comp.html_url) {
                                    htmlContent = `<iframe src="${comp.htmlUrl || comp.html_url}" style="width:100%;height:100%;border:none;"></iframe>`;
                                }
                            }
                        }
                        if (parsed.sessionId) {
                            textMessage += `Session: ${parsed.sessionId}\n`;
                        }
                        if (parsed.projectId) {
                            textMessage += `Project: ${parsed.projectId}\n`;
                        }
                    } catch (e) {
                        textMessage += item.text;
                    }
                }
            }

            if (htmlContent) {
                this.showPreview(htmlContent);
            } else if (textMessage) {
                this.showPreviewText(textMessage);
            }
        }

        // Refresh screens
        const projectName = document.getElementById('project-select').value;
        if (projectName) {
            setTimeout(() => this.loadScreens(projectName), 2000);
        }
    }

    showPreview(htmlContent) {
        document.getElementById('preview-placeholder').classList.add('hidden');
        document.getElementById('preview-result').classList.remove('hidden');

        const iframe = document.getElementById('preview-iframe');
        iframe.srcdoc = htmlContent;

        // Store for copy
        this._lastHtml = htmlContent;
    }

    showPreviewText(text) {
        document.getElementById('preview-placeholder').classList.add('hidden');
        document.getElementById('preview-result').classList.remove('hidden');

        const iframe = document.getElementById('preview-iframe');
        iframe.srcdoc = `
            <html>
            <body style="font-family: Inter, sans-serif; padding: 24px; background: #111; color: #f0f0f5; line-height: 1.6;">
                <pre style="white-space: pre-wrap; word-wrap: break-word;">${text.replace(/</g, '&lt;')}</pre>
            </body>
            </html>`;

        this._lastHtml = text;
    }

    /* --- UI Helpers --- */

    showGenerationProgress(show) {
        const progress = document.getElementById('generation-progress');
        const placeholder = document.getElementById('preview-placeholder');
        const result = document.getElementById('preview-result');

        if (show) {
            progress.classList.remove('hidden');
            placeholder.classList.add('hidden');
            result.classList.add('hidden');
            // Reset steps
            for (let i = 1; i <= 4; i++) {
                const step = document.getElementById(`step-${i}`);
                step.className = 'progress-step';
            }
        } else {
            progress.classList.add('hidden');
        }
    }

    setProgressStep(stepNum) {
        for (let i = 1; i <= 4; i++) {
            const step = document.getElementById(`step-${i}`);
            if (i < stepNum) {
                step.className = 'progress-step done';
            } else if (i === stepNum) {
                step.className = 'progress-step active';
            } else {
                step.className = 'progress-step';
            }
        }
    }

    switchTab(tabName) {
        // Update nav
        document.querySelectorAll('.nav-btn').forEach(btn => {
            btn.classList.toggle('active', btn.dataset.tab === tabName);
        });

        // Update content
        document.querySelectorAll('.tab-content').forEach(tab => {
            tab.classList.toggle('active', tab.id === `tab-${tabName}`);
        });
    }

    showModal(modalId) {
        document.getElementById(modalId).classList.remove('hidden');
    }

    hideModal(modalId) {
        document.getElementById(modalId).classList.add('hidden');
    }

    showCreateProject() {
        document.getElementById('new-project-name').value = '';
        this.showModal('modal-create-project');
    }

    showToast(message, type = 'info') {
        const toasts = document.getElementById('toasts');
        const toast = document.createElement('div');
        toast.className = `toast ${type}`;

        const icons = {
            success: '✅',
            error: '❌',
            info: 'ℹ️'
        };

        toast.innerHTML = `<span>${icons[type] || 'ℹ️'}</span> ${this.escapeHtml(message)}`;
        toasts.appendChild(toast);

        setTimeout(() => {
            toast.style.animation = 'toastOut 0.3s ease forwards';
            setTimeout(() => toast.remove(), 300);
        }, 4000);
    }

    escapeHtml(str) {
        const div = document.createElement('div');
        div.textContent = str;
        return div.innerHTML;
    }

    sleep(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    /* --- Event Binding --- */

    bindEvents() {
        // Navigation
        document.querySelectorAll('.nav-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                this.switchTab(btn.dataset.tab);
            });
        });

        // Generate
        document.getElementById('btn-generate').addEventListener('click', () => this.generateDesign());

        // Character counter
        document.getElementById('prompt-input').addEventListener('input', (e) => {
            document.getElementById('char-count').textContent = `${e.target.value.length} символов`;
        });

        // Settings
        document.getElementById('btn-save-settings').addEventListener('click', () => this.saveSettings());
        document.getElementById('btn-test-connection').addEventListener('click', () => this.testConnection());

        // Toggle API key visibility
        document.getElementById('btn-toggle-key').addEventListener('click', () => {
            const input = document.getElementById('api-key-input');
            input.type = input.type === 'password' ? 'text' : 'password';
        });

        // Projects
        document.getElementById('btn-create-project').addEventListener('click', () => this.showCreateProject());
        document.getElementById('btn-new-project').addEventListener('click', () => this.showCreateProject());
        document.getElementById('btn-refresh-projects').addEventListener('click', () => this.loadProjects());

        document.getElementById('btn-confirm-create-project').addEventListener('click', () => {
            const name = document.getElementById('new-project-name').value.trim();
            if (name) this.createProject(name);
        });

        // Screens
        document.getElementById('screens-project-select').addEventListener('change', (e) => {
            if (e.target.value) this.loadScreens(e.target.value);
        });
        document.getElementById('btn-refresh-screens').addEventListener('click', () => {
            const val = document.getElementById('screens-project-select').value;
            if (val) this.loadScreens(val);
        });

        // Copy HTML
        document.getElementById('btn-copy-html').addEventListener('click', () => {
            if (this._lastHtml) {
                navigator.clipboard.writeText(this._lastHtml)
                    .then(() => this.showToast('HTML скопирован!', 'success'))
                    .catch(() => this.showToast('Не удалось скопировать', 'error'));
            }
        });

        // Open in Stitch
        document.getElementById('btn-open-stitch').addEventListener('click', () => {
            window.open('https://stitch.withgoogle.com/', '_blank');
        });

        // Enhance prompt
        document.getElementById('btn-enhance').addEventListener('click', async () => {
            const prompt = document.getElementById('prompt-input').value.trim();
            if (!prompt) {
                this.showToast('Сначала введите промпт', 'error');
                return;
            }
            this.showToast('Улучшение промпта...', 'info');
            try {
                const result = await this.api.callTool('enhance_prompt', { prompt });
                if (result?.content) {
                    const text = result.content.find(c => c.type === 'text');
                    if (text) {
                        document.getElementById('prompt-input').value = text.text;
                        document.getElementById('char-count').textContent = `${text.text.length} символов`;
                        this.showToast('Промпт улучшен!', 'success');
                    }
                }
            } catch (err) {
                this.showToast('Функция улучшения недоступна', 'error');
            }
        });

        // Modal close buttons
        document.querySelectorAll('.modal-close, .modal-footer .btn-ghost').forEach(btn => {
            btn.addEventListener('click', () => {
                const modalId = btn.dataset.modal;
                if (modalId) this.hideModal(modalId);
            });
        });

        // Close modals on overlay click
        document.querySelectorAll('.modal-overlay').forEach(overlay => {
            overlay.addEventListener('click', (e) => {
                if (e.target === overlay) overlay.classList.add('hidden');
            });
        });

        // Enter key in project name
        document.getElementById('new-project-name').addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                const name = e.target.value.trim();
                if (name) this.createProject(name);
            }
        });

        // Ctrl+Enter to generate
        document.getElementById('prompt-input').addEventListener('keydown', (e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                this.generateDesign();
            }
        });

        // ---- Higgsfield ----

        // Mode switching
        document.querySelectorAll('input[name="hf-mode"]').forEach(radio => {
            radio.addEventListener('change', (e) => {
                const imageGroup = document.getElementById('hf-image-input-group');
                imageGroup.style.display = e.target.value === 'image-to-video' ? 'flex' : 'none';
            });
        });

        // Generate media
        document.getElementById('btn-hf-generate').addEventListener('click', () => this.generateMedia());

        // Toggle HF key visibility
        const btnToggleHf = document.getElementById('btn-toggle-hf-key');
        if (btnToggleHf) {
            btnToggleHf.addEventListener('click', () => {
                const input = document.getElementById('hf-key-secret');
                input.type = input.type === 'password' ? 'text' : 'password';
            });
        }

        // Test Higgsfield
        const btnTestHf = document.getElementById('btn-test-hf');
        if (btnTestHf) {
            btnTestHf.addEventListener('click', () => this.testHiggsfield());
        }

        // Download HF media
        const btnHfDownload = document.getElementById('btn-hf-download');
        if (btnHfDownload) {
            btnHfDownload.addEventListener('click', () => {
                if (this._lastHfMediaUrl) {
                    window.open(this._lastHfMediaUrl, '_blank');
                }
            });
        }
    }

    /* --- Higgsfield Methods --- */

    async testHiggsfield() {
        const infoEl = document.getElementById('connection-info');
        infoEl.className = 'connection-info visible';
        infoEl.textContent = 'Проверка Higgsfield API...';

        if (!this.hfApi.keyId || !this.hfApi.keySecret) {
            infoEl.className = 'connection-info visible error';
            infoEl.textContent = '❌ Higgsfield API ключи не установлены.\nВведите Key ID и Key Secret в настройках.';
            return;
        }

        try {
            // Validate credentials with a simple request
            const response = await fetch(`${this.hfApi.baseUrl}/flux-pro/kontext/max/text-to-image`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': this.hfApi.getAuthHeader()
                },
                body: JSON.stringify({ input: { prompt: 'test', aspect_ratio: '1:1' } })
            });

            // 400 = auth OK but bad request, 200 = OK, 401/403 = bad credentials
            if (response.status === 401 || response.status === 403) {
                infoEl.className = 'connection-info visible error';
                infoEl.textContent = '❌ Неверные API ключи Higgsfield.\nПроверьте Key ID и Key Secret.';
            } else {
                infoEl.className = 'connection-info visible success';
                infoEl.textContent = `✅ Higgsfield API подключён!\n\nKey ID: ${this.hfApi.keyId.substring(0, 8)}...\nПлатформа: platform.higgsfield.ai\nСтатус: Активен (HTTP ${response.status})`;
                this.showToast('Higgsfield API работает!', 'success');
            }
        } catch (err) {
            infoEl.className = 'connection-info visible error';
            infoEl.textContent = `❌ Ошибка Higgsfield:\n${err.message}`;
        }
    }

    async generateMedia() {
        if (this.isHfGenerating) return;

        const mode = document.querySelector('input[name="hf-mode"]:checked')?.value || 'text-to-image';
        const prompt = document.getElementById('hf-prompt').value.trim();
        const model = document.getElementById('hf-model-select').value;
        const imageUrl = document.getElementById('hf-image-url')?.value.trim();

        if (!prompt && mode === 'text-to-image') {
            this.showToast('Введите описание для генерации', 'error');
            return;
        }

        if (mode === 'image-to-video' && !imageUrl) {
            this.showToast('Укажите URL изображения для видео', 'error');
            return;
        }

        if (!this.hfApi.keyId || !this.hfApi.keySecret) {
            this.showToast('Установите Higgsfield API ключи в настройках', 'error');
            return;
        }

        this.isHfGenerating = true;
        const btn = document.getElementById('btn-hf-generate');
        btn.disabled = true;
        btn.innerHTML = `
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" class="spin">
                <path d="M21 12a9 9 0 11-6.219-8.56"/>
            </svg>
            Генерация...`;

        // Show progress
        document.getElementById('hf-generation-progress').classList.remove('hidden');
        document.getElementById('hf-preview-placeholder').classList.add('hidden');
        const hfResult = document.getElementById('hf-result');
        if (hfResult) hfResult.classList.add('hidden');

        try {
            let result;
            if (mode === 'text-to-image') {
                result = await this.hfApi.textToImage(prompt, model);
            } else {
                result = await this.hfApi.imageToVideo(imageUrl, prompt, model);
            }

            // Poll for completion if we get a request_id
            if (result.request_id && result.status !== 'completed') {
                result = await this.pollHfGeneration(result.request_id);
            }

            this.handleHfResult(result, mode);
            this.showToast('Медиа успешно сгенерировано! 🎉', 'success');
        } catch (err) {
            console.error('HF Generation error:', err);
            this.showToast(`Ошибка: ${err.message}`, 'error');
            document.getElementById('hf-generation-progress').classList.add('hidden');
            document.getElementById('hf-preview-placeholder').classList.remove('hidden');
        } finally {
            this.isHfGenerating = false;
            btn.disabled = false;
            btn.innerHTML = `
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z"/>
                </svg>
                Сгенерировать`;
        }
    }

    async pollHfGeneration(requestId, maxAttempts = 60) {
        for (let i = 0; i < maxAttempts; i++) {
            await this.sleep(3000);
            try {
                const status = await this.hfApi.checkStatus(requestId);
                if (status.status === 'completed') {
                    return status;
                }
                if (status.status === 'failed' || status.status === 'nsfw') {
                    throw new Error(`Генерация не удалась: ${status.status}`);
                }
                // queued, in_progress — continue polling
            } catch (err) {
                if (i === maxAttempts - 1) throw err;
            }
        }
        throw new Error('Превышено время ожидания');
    }

    handleHfResult(result, mode) {
        document.getElementById('hf-generation-progress').classList.add('hidden');
        const resultEl = document.getElementById('hf-result');
        const wrapper = document.getElementById('hf-media-wrapper');

        if (!resultEl || !wrapper) return;

        resultEl.classList.remove('hidden');

        // Extract media URL from Higgsfield response format:
        // Images: { images: [{ url: "..." }] }
        // Video: { video: { url: "..." } }
        let mediaUrl = '';
        let isVideo = false;

        if (result.images && result.images.length > 0) {
            mediaUrl = result.images[0].url || '';
        } else if (result.video && result.video.url) {
            mediaUrl = result.video.url;
            isVideo = true;
        } else if (result.output) {
            if (Array.isArray(result.output)) {
                mediaUrl = result.output[0]?.url || result.output[0] || '';
            } else if (typeof result.output === 'string') {
                mediaUrl = result.output;
            } else if (result.output.url) {
                mediaUrl = result.output.url;
            }
        } else if (result.url) {
            mediaUrl = result.url;
        }

        this._lastHfMediaUrl = mediaUrl;

        if (isVideo || mode === 'image-to-video') {
            wrapper.innerHTML = mediaUrl
                ? `<video src="${mediaUrl}" controls autoplay loop></video>`
                : `<pre style="color: var(--text-secondary); padding: 24px; white-space: pre-wrap;">${JSON.stringify(result, null, 2)}</pre>`;
        } else {
            wrapper.innerHTML = mediaUrl
                ? `<img src="${mediaUrl}" alt="Generated image" loading="lazy">`
                : `<pre style="color: var(--text-secondary); padding: 24px; white-space: pre-wrap;">${JSON.stringify(result, null, 2)}</pre>`;
        }
    }
}

// Add spin animation for loading button
const spinStyle = document.createElement('style');
spinStyle.textContent = `
    .spin { animation: spin 1s linear infinite; }
    @keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
`;
document.head.appendChild(spinStyle);

// Initialize app when DOM is ready
let app;
document.addEventListener('DOMContentLoaded', () => {
    app = new App();
});
