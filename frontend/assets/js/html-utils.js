// Shared HTML escaping helper for text and attribute contexts.
// Always use this before placing database/user-supplied values into innerHTML.
(function () {
    function escapeHtml(value) {
        if (value === null || value === undefined) return '';
        return String(value).replace(/[&<>"']/g, function (ch) {
            switch (ch) {
                case '&': return '&amp;';
                case '<': return '&lt;';
                case '>': return '&gt;';
                case '"': return '&quot;';
                case "'": return '&#39;';
                default: return ch;
            }
        });
    }

    window.escapeHtml = escapeHtml;
    window.escapeAttr = escapeHtml;
})();
