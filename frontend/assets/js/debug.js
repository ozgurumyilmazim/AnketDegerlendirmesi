// Debug script – fetches all users and renders a table
// This script is intended for temporary troubleshooting.

(async () => {
    if (!window.PG_API) {
        document.getElementById('status').textContent = 'DB client not initialized.';
        return;
    }
    try {
        const { data: users, error: err } = await PG_API.from('users_admin_view').select('id, email, role');
        if (err) throw err;

        const tbody = document.querySelector('#usersTable tbody');
        tbody.innerHTML = '';
        (users || []).forEach(row => {
            const tr = document.createElement('tr');
            [row.email || '(no email)', row.role || '(none)', row.id].forEach(value => {
                const td = document.createElement('td');
                td.textContent = value == null ? '' : String(value);
                tr.appendChild(td);
            });
            tbody.appendChild(tr);
        });
        document.getElementById('status').textContent = `Loaded ${(users || []).length} users`;
    } catch (e) {
        console.error('Debug fetch error:', e);
        document.getElementById('status').textContent = 'Error loading data – check console.';
    }
})();
