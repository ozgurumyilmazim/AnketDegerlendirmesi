// ====================================================================
// PostgreSQL API CONFIGURATION (via PostgREST)
// Replaces PG_API and the Express API layer
// ====================================================================

window.PG_CONFIG = {
    // Dev: PostgREST at postgrest:3000 (internal Docker hostname)
    // Prod: same-origin /api, proxied to PostgREST by nginx
    // Same-origin /api works behind nginx (Docker or a public host).
    apiUrl: window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1'
        ? 'http://postgrest:3000'
        : '/api',
    tables: {
        testResults: 'test_results',
        participants: 'participants',
        questions: 'questions',
        reports: 'reports'
    }
};

// ====================================================================
// AuthService — JWT-based auth via PostgREST /rpc/login
// ====================================================================
window.AuthService = {
    _token: localStorage.getItem('mmpi_token'),

    getToken() {
        return this._token;
    },

    setToken(token) {
        this._token = token;
        if (token) {
            localStorage.setItem('mmpi_token', token);
        } else {
            localStorage.removeItem('mmpi_token');
        }
    },

    _decodeJWT(token) {
        try {
            const payload = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
            const padded = payload.padEnd(Math.ceil(payload.length / 4) * 4, '=');
            const binary = atob(padded);
            const bytes = Uint8Array.from(binary, c => c.charCodeAt(0));
            return JSON.parse(new TextDecoder('utf-8').decode(bytes));
        } catch (_) {
            return null;
        }
    },

    async signIn(email, password) {
        try {
            const res = await fetch(window.PG_CONFIG.apiUrl + '/rpc/login', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ email, password }),
            });
            let text = '';
            try { text = await res.text(); } catch (_) { text = ''; }
            let body = null;
            try { body = text ? JSON.parse(text) : null; } catch (_) { body = null; }
            if (!res.ok) {
                let message = body && (body.message || body.error || body.details);
                if (!message && res.status === 429) message = 'Çok fazla giriş denemesi. Lütfen biraz bekleyin.';
                if (!message) message = text || 'Login failed';
                throw new Error(message);
            }
            const token = typeof body === 'string' ? body : (body && (body.token || body.access_token)) || (text ? text.replace(/^"|"$/g, '') : null);
            if (!token) throw new Error('Login failed');
            this.setToken(token);
            const claims = this._decodeJWT(token);
            const user = {
                id: claims.user_id,
                email: claims.email,
                name: claims.name,
                role: claims.role_name,
                user_metadata: { name: claims.name, full_name: claims.name }
            };
            return { data: { user, session: { access_token: token } } };
        } catch (err) {
            return { data: null, error: err };
        }
    },

    async signOut() {
        this.setToken(null);
    },

    async resetPassword(email) {
        const base = (window.MailService && typeof window.MailService.getApiBase === 'function')
            ? window.MailService.getApiBase()
            : (window.location.origin + '/api');
        const res = await fetch(base + '/mail/password-reset/request', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
            body: JSON.stringify({ email })
        });
        let body = null;
        try {
            body = await res.json();
        } catch (_) {
            body = null;
        }
        if (!res.ok) {
            let message = '';
            if (body && (body.cloudflare_error === true || body.error_name)) {
                message = 'Sunucu şu anda yanıt veremiyor (HTTP ' + res.status + '). Lütfen birkaç dakika sonra tekrar deneyin.';
            } else if (body) {
                if (body.error && body.detail) {
                    message = body.error + ': ' + body.detail;
                } else {
                    message = body.detail || body.error || body.message || '';
                }
            }
            throw new Error(message || 'Şifre sıfırlama isteği gönderilemedi.');
        }
        return body || { ok: true };
    },

    async confirmPasswordReset(resetToken, newPassword) {
        const base = (window.MailService && typeof window.MailService.getApiBase === 'function')
            ? window.MailService.getApiBase()
            : (window.location.origin + '/api');
        // Call anonymously on purpose: a stale token in localStorage must not
        // block completing the reset flow.
        const res = await fetch(base + '/rpc/reset_password', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
            body: JSON.stringify({ reset_token: resetToken, new_password: newPassword })
        });
        let body = null;
        try {
            body = await res.json();
        } catch (_) {
            body = null;
        }
        if (!res.ok) {
            if (body && (body.cloudflare_error === true || body.error_name)) {
                throw new Error('Sunucu şu anda yanıt veremiyor (HTTP ' + res.status + '). Lütfen birkaç dakika sonra tekrar deneyin.');
            }
            const message = body && (body.message || body.error || body.details);
            throw new Error(message || 'Şifre sıfırlama başarısız.');
        }
        return body || { ok: true };
    },

    async getSession() {
        if (!this._token) return { data: { session: null } };
        const claims = this._decodeJWT(this._token);
        if (!claims || claims.exp * 1000 < Date.now()) {
            this.setToken(null);
            return { data: { session: null } };
        }
        return {
            data: {
                session: {
                    user: {
                        id: claims.user_id,
                        email: claims.email,
                        name: claims.name,
                        role: claims.role_name
                    }
                }
            }
        };
    },

    async getUser() {
        const { data: { session } } = await this.getSession();
        return { data: { user: session?.user || null } };
    },

    async getUserRole() {
        const { data: { session } } = await this.getSession();
        return session?.user?.role || null;
    },

    async isAdmin() {
        const role = await this.getUserRole();
        return role === 'admin';
    },

    onAuthStateChange(callback) {
        const { data: { session } } = this._decodeJWT(this._token)
            ? { data: { session: true } }
            : { data: { session: null } };
        callback(session ? 'SIGNED_IN' : 'SIGNED_OUT', session);
        return { data: { subscription: { unsubscribe: () => { } } } };
    }
};

// ====================================================================
// PG_API — generic CRUD via PostgREST (mimics PG_API.from())
// ====================================================================
window.PG_API = {
    _getHeaders(profile, withAuth = true) {
        const headers = {
            'Content-Type': 'application/json',
            'Accept-Profile': profile || 'public',
            'Content-Profile': profile || 'public',
        };
        const token = withAuth ? localStorage.getItem('mmpi_token') : null;
        if (token) headers['Authorization'] = 'Bearer ' + token;
        return headers;
    },

    _isStaffPage() {
        const path = window.location.pathname || '';
        return /(^|\/)admin\//.test(path) || /\/report\.html$/.test(path);
    },

    _clearStaffSession() {
        localStorage.removeItem('mmpi_token');
        if (window.AuthService) window.AuthService._token = null;
    },

    _redirectToLogin() {
        const path = window.location.pathname || '';
        if (/login\.html$/.test(path) || /reset-password\.html$/.test(path)) return;
        window.location.href = path.includes('/admin/') ? 'login.html' : 'admin/login.html';
    },

    _buildError(status, text) {
        let body = null;
        try { body = text ? JSON.parse(text) : null; } catch (_) { body = null; }
        const message = (body && (body.message || body.error || body.details || body.hint))
            || text
            || ('İstek başarısız (HTTP ' + status + ')');
        const err = new Error(String(message));
        err.status = status;
        if (body && typeof body === 'object') {
            if (body.code) err.code = body.code;
            if (body.details) err.details = body.details;
            if (body.hint) err.hint = body.hint;
        }
        return err;
    },

    async _fetch(path, options = {}) {
        const fetchOptions = { ...options };
        delete fetchOptions.withAuth;

        const perform = async (withAuth) => {
            const res = await fetch(window.PG_CONFIG.apiUrl + path, {
                ...fetchOptions,
                headers: { ...this._getHeaders(options.profile, withAuth), ...options.headers },
            });
            const text = res.status === 204 ? '' : await res.text();
            return { res, text };
        };

        try {
            const hadToken = Boolean(localStorage.getItem('mmpi_token')) && options.withAuth !== false;
            let { res, text } = await perform(hadToken);

            // Public/participant pages should keep working with a stale staff
            // token in localStorage: drop it and retry anonymously once.
            if (res.status === 401 && hadToken && !this._isStaffPage()) {
                this._clearStaffSession();
                ({ res, text } = await perform(false));
            }

            // PostgREST returns 204 No Content for some operations
            if (res.status === 204) return { data: null, error: null };
            if (!res.ok) {
                if (res.status === 401 && hadToken && this._isStaffPage()) {
                    this._clearStaffSession();
                    this._redirectToLogin();
                }
                return { data: null, error: this._buildError(res.status, text) };
            }
            try {
                return { data: JSON.parse(text), error: null };
            } catch (_) {
                return { data: null, error: new Error('Invalid JSON response') };
            }
        } catch (err) {
            return { data: null, error: err instanceof Error ? err : new Error(String(err)) };
        }
    },

    async get(path) {
        return this._fetch(path);
    },

    async post(path, body) {
        return this._fetch(path, {
            method: 'POST',
            body: JSON.stringify(body),
        });
    },

    async put(path, body) {
        return this._fetch(path, {
            method: 'PUT',
            body: JSON.stringify(body),
        });
    },

    async del(path) {
        return this._fetch(path, { method: 'DELETE' });
    },

    // Chainable query builder matching PG_API API
    from(table) {
        const self = this;
        let _select = '*';
        let _filters = [];
        let _orderBy = null;
        let _orderDir = 'asc';
        let _limit = null;
        let _single = false;
        let _insertData = null;
        let _updateData = null;
        let _upsertData = null;
        let _onConflict = 'id';
        let _operation = 'select';

        const _buildQuery = () => {
            const params = new URLSearchParams();
            _filters.forEach(f => {
                if (f.type === 'in') {
                    params.append(f.field, 'in.(' + f.value.join(',') + ')');
                } else if (f.type) {
                    params.append(f.field, f.type + '.' + f.value);
                } else {
                    params.append(f.field, 'eq.' + f.value);
                }
            });
            if (_orderBy) params.set('order', _orderBy + '.' + (_orderDir === 'asc' ? 'asc' : 'desc'));
            if (_limit) params.set('limit', _limit);
            const qs = params.toString();
            return qs ? '?' + qs : '';
        };

        return {
            select(columns) {
                if (columns) _select = columns;
                return this;
            },
            eq(field, value) {
                _filters.push({ field, value, type: 'eq' });
                return this;
            },
            neq(field, value) {
                _filters.push({ field, value, type: 'neq' });
                return this;
            },
            gt(field, value) {
                _filters.push({ field, value, type: 'gt' });
                return this;
            },
            gte(field, value) {
                _filters.push({ field, value, type: 'gte' });
                return this;
            },
            lt(field, value) {
                _filters.push({ field, value, type: 'lt' });
                return this;
            },
            lte(field, value) {
                _filters.push({ field, value, type: 'lte' });
                return this;
            },
            like(field, pattern) {
                _filters.push({ field, value: pattern, type: 'like' });
                return this;
            },
            ilike(field, pattern) {
                _filters.push({ field, value: pattern, type: 'ilike' });
                return this;
            },
            is(field, value) {
                _filters.push({ field, value, type: 'is' });
                return this;
            },
            in(field, values) {
                const arr = Array.isArray(values) ? values : [values];
                _filters.push({ field, value: arr.filter(v => v != null), type: 'in' });
                return this;
            },
            order(column, { ascending = true } = {}) {
                _orderBy = column;
                _orderDir = ascending ? 'asc' : 'desc';
                return this;
            },
            limit(n) {
                _limit = n;
                return this;
            },
            single() {
                _single = true;
                return this;
            },
            maybeSingle() {
                _single = true;
                return this;
            },
            async then(resolve, reject) {
                let result;
                if (_operation === 'insert' && _insertData) {
                    const selectStr = _select !== '*' ? _select : '';
                    const qs = selectStr ? '?select=' + selectStr : '';
                    result = await self._fetch('/' + table + qs, {
                        method: 'POST',
                        body: JSON.stringify(_insertData),
                        headers: { 'Prefer': 'return=representation' },
                    });
                } else if (_operation === 'upsert' && _upsertData) {
                    const selectStr = _select !== '*' ? _select : '';
                    const qs = '?on_conflict=' + _onConflict + (selectStr ? '&select=' + selectStr : '');
                    const body = Array.isArray(_upsertData) ? _upsertData : [_upsertData];
                    result = await self._fetch('/' + table + qs, {
                        method: 'POST',
                        body: JSON.stringify(body),
                        headers: { 'Prefer': 'return=representation, resolution=merge-duplicates' },
                    });
                } else if (_operation === 'update') {
                    const qs = _buildQuery();
                    if (!qs) {
                        const err = 'Update requires .eq() filter';
                        reject?.({ message: err });
                        return resolve?.({ data: null, error: err });
                    }
                    result = await self._fetch('/' + table + qs, {
                        method: 'PATCH',
                        body: JSON.stringify(_updateData),
                    });
                } else if (_operation === 'delete') {
                    const qs = _buildQuery();
                    if (!qs) {
                        const err = 'Delete requires .eq() filter';
                        reject?.({ message: err });
                        return resolve?.({ data: null, error: err });
                    }
                    result = await self._fetch('/' + table + qs, { method: 'DELETE' });
                } else {
                    const qs = _buildQuery();
                    const selectQs = _select !== '*' ? '?select=' + _select : '';
                    const qsPart = qs ? qs.substring(1) : '';
                    const combinedQs = selectQs
                        ? (qsPart ? selectQs + '&' + qsPart : selectQs)
                        : (qsPart ? '?' + qsPart : '');
                    result = await self._fetch('/' + table + combinedQs);
                }
                if (result.error) {
                    reject?.({ message: result.error });
                    return resolve?.({ data: null, error: result.error });
                }
                let data = result.data || [];
                if (!Array.isArray(data)) data = [data];
                if (_single) data = data[0] || null;
                _insertData = null;
                _updateData = null;
                _upsertData = null;
                _onConflict = 'id';
                _operation = 'select';
                resolve?.({ data, error: null });
                return { data, error: null };
            },
            insert(items) {
                const arr = Array.isArray(items) ? items : [items];
                _insertData = arr[0];
                _operation = 'insert';
                return this;
            },
            update(values) {
                _updateData = values;
                _operation = 'update';
                return this;
            },
            delete() {
                _operation = 'delete';
                return this;
            },
            upsert(items, options) {
                _upsertData = Array.isArray(items) ? items : [items];
                _onConflict = options?.onConflict || 'id';
                _operation = 'upsert';
                return this;
            },
        };
    },

    // RPC call — POST /rpc/function_name with params
    async rpc(name, params = {}, options = undefined) {
        const fetchOptions = {
            ...(options || {}),
            method: 'POST',
            body: JSON.stringify(params),
        };
        return this._fetch('/rpc/' + name, fetchOptions);
    }
};

document.addEventListener('DOMContentLoaded', () => {
    console.log('PG API (PostgREST) config loaded. Server:', window.PG_CONFIG.apiUrl);
});
