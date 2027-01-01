// ====================================================================
// MailService — sends email through mail_service via the nginx proxy.
// The endpoint is proxied at /api/mail/send and uses the same JWT as
// PG_API / MediaService.
// ====================================================================
window.MailService = {
    getApiBase() {
        const configured = window.PG_CONFIG && window.PG_CONFIG.apiUrl;
        if (configured && /\/api\/?$/.test(configured)) {
            try {
                const url = new URL(configured, window.location.origin);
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
            throw new Error(message || ('E-posta gönderilemedi (HTTP ' + res.status + ')'));
        }
        return body;
    },

    async send(message) {
        const payload = message || {};
        const res = await fetch(this.getApiBase() + '/mail/send', {
            method: 'POST',
            headers: Object.assign(
                { 'Content-Type': 'application/json', Accept: 'application/json' },
                this.authHeaders()
            ),
            body: JSON.stringify(payload)
        });
        return this.parseResponse(res);
    },

    async listEmailLogs(filters) {
        const query = new URLSearchParams();
        Object.keys(filters || {}).forEach((key) => {
            const value = filters[key];
            if (value !== undefined && value !== null && value !== '') {
                query.set(key, String(value));
            }
        });
        const suffix = query.toString() ? '?' + query.toString() : '';
        const res = await fetch(this.getApiBase() + '/mail/email-logs' + suffix, {
            method: 'GET',
            headers: Object.assign(
                { Accept: 'application/json' },
                this.authHeaders()
            )
        });
        return this.parseResponse(res);
    },

    async emailLogOptions() {
        const res = await fetch(this.getApiBase() + '/mail/email-logs/options', {
            method: 'GET',
            headers: Object.assign(
                { Accept: 'application/json' },
                this.authHeaders()
            )
        });
        return this.parseResponse(res);
    },

    async getEmailLog(id) {
        const res = await fetch(this.getApiBase() + '/mail/email-logs/' + encodeURIComponent(id), {
            method: 'GET',
            headers: Object.assign(
                { Accept: 'application/json' },
                this.authHeaders()
            )
        });
        return this.parseResponse(res);
    },

    async resendEmailLog(id) {
        const res = await fetch(this.getApiBase() + '/mail/email-logs/' + encodeURIComponent(id) + '/resend', {
            method: 'POST',
            headers: Object.assign(
                { 'Content-Type': 'application/json', Accept: 'application/json' },
                this.authHeaders()
            ),
            body: '{}'
        });
        return this.parseResponse(res);
    }
};
