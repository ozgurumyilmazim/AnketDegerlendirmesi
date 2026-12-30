// ====================================================================
// MediaService — uploads and media library backed by upload_service
// Upload endpoint is proxied by nginx at /api/upload, and uploaded
// files are served from /uploads/. Uses the same JWT as PG_API.
// ====================================================================
window.MediaService = {
    getApiBase() {
        const configured = window.PG_CONFIG && window.PG_CONFIG.apiUrl;
        if (configured && /\/api\/?$/.test(configured)) {
            try {
                const url = new URL(configured, window.location.origin);
                // Stay on the current origin so uploads work with or without
                // the "www." prefix and do not depend on CORS.
                if (url.origin === window.location.origin) {
                    return url.pathname.replace(/\/$/, '');
                }
            } catch (_) {
                // Fall through to the same-origin proxy below.
            }
        }
        return window.location.origin + '/api';
    },

    getToken() {
        return localStorage.getItem('mmpi_token');
    },

    authHeaders() {
        const token = this.getToken();
        if (!token) throw new Error('Oturum bulunamadı. Lütfen tekrar giriş yapın.');
        return { Authorization: 'Bearer ' + token };
    },

    async parseResponse(res) {
        let body = null;
        try {
            body = await res.json();
        } catch (_) {
            body = null;
        }
        if (!res.ok) {
            const message = (body && (body.error || body.message)) || ('İşlem başarısız (HTTP ' + res.status + ')');
            throw new Error(message);
        }
        return body;
    },

    async upload(file, category) {
        if (!file) throw new Error('Dosya seçilmedi.');
        const formData = new FormData();
        formData.append('file', file);
        if (category) formData.append('category', category);

        const res = await fetch(this.getApiBase() + '/upload', {
            method: 'POST',
            headers: this.authHeaders(),
            body: formData
        });
        const body = await this.parseResponse(res);
        return body && body.file ? body.file : body;
    },

    async list(options) {
        const opts = options || {};
        const params = new URLSearchParams();
        params.set('limit', String(opts.limit || 60));
        params.set('offset', String(opts.offset || 0));
        if (opts.category) params.set('category', opts.category);

        const res = await fetch(this.getApiBase() + '/uploads?' + params.toString(), {
            method: 'GET',
            headers: Object.assign({ Accept: 'application/json' }, this.authHeaders())
        });
        return this.parseResponse(res);
    },

    async remove(id) {
        const res = await fetch(this.getApiBase() + '/uploads/' + encodeURIComponent(id), {
            method: 'DELETE',
            headers: this.authHeaders()
        });
        return this.parseResponse(res);
    },

    // Opens a file picker and uploads the selected file.
    // Returns a promise resolving with the created file metadata (or null).
    pickAndUpload(options) {
        const opts = options || {};
        return new Promise((resolve, reject) => {
            const input = document.createElement('input');
            input.type = 'file';
            if (opts.accept) input.accept = opts.accept;
            input.style.display = 'none';
            document.body.appendChild(input);

            let settled = false;

            const cleanup = () => {
                window.removeEventListener('focus', onWindowFocus);
                if (input.parentNode) input.remove();
            };

            const finish = (value) => {
                if (settled) return;
                settled = true;
                cleanup();
                resolve(value);
            };

            const fail = (err) => {
                if (settled) return;
                settled = true;
                cleanup();
                if (typeof opts.onError === 'function') opts.onError(err);
                reject(err);
            };

            // Some browsers do not fire "change" when the picker is cancelled.
            // Use the focus event as a fallback so the UI does not stay stuck.
            const onWindowFocus = () => {
                window.setTimeout(() => {
                    if (settled || !document.hasFocus()) return;
                    if (!input.files || input.files.length === 0) finish(null);
                }, 500);
            };
            window.addEventListener('focus', onWindowFocus);

            input.addEventListener('cancel', () => finish(null));

            input.addEventListener('change', async () => {
                const file = input.files && input.files[0];
                if (!file) {
                    finish(null);
                    return;
                }
                try {
                    const saved = await this.upload(file, opts.category);
                    if (typeof opts.onUploaded === 'function') opts.onUploaded(saved);
                    finish(saved);
                } catch (err) {
                    fail(err);
                }
            });

            try {
                input.click();
            } catch (err) {
                fail(err);
            }
        });
    },

    // Open/download via the authenticated upload_service endpoint. PDFs are
    // never served publicly from /uploads/.
    contentUrl(file) {
        const id = file && file.id;
        if (!id) throw new Error('Dosya bulunamadı.');
        return this.getApiBase() + '/uploads/' + encodeURIComponent(id) + '/content';
    },

    async openFile(file) {
        if (!file) throw new Error('Dosya seçilmedi.');
        const res = await fetch(this.contentUrl(file), {
            method: 'GET',
            headers: this.authHeaders()
        });
        if (!res.ok) {
            let message = 'Dosya açılamadı (HTTP ' + res.status + ')';
            try {
                const body = await res.json();
                if (body && (body.error || body.message)) message = body.error || body.message;
            } catch (_) {
                // keep fallback message
            }
            throw new Error(message);
        }
        const blob = await res.blob();
        const objectUrl = URL.createObjectURL(blob);
        const opened = window.open(objectUrl, '_blank', 'noopener');
        if (!opened) {
            const a = document.createElement('a');
            a.href = objectUrl;
            a.download = file.original_name || 'dosya';
            document.body.appendChild(a);
            a.click();
            a.remove();
        }
        setTimeout(() => URL.revokeObjectURL(objectUrl), 60000);
    },

    // Converts a stored media path into a URL usable from /admin/ pages.
    resolveUrl(url) {
        const value = String(url || '').trim();
        if (!value) return '';
        if (/^(https?:)?\/\//i.test(value) || value.charAt(0) === '/' || value.indexOf('data:') === 0) {
            return value;
        }
        return '../' + value.replace(/^\.\//, '');
    },

    formatSize(bytes) {
        const value = Number(bytes || 0);
        if (value < 1024) return value + ' B';
        if (value < 1024 * 1024) return (value / 1024).toFixed(1) + ' KB';
        return (value / (1024 * 1024)).toFixed(1) + ' MB';
    }
};
