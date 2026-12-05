# Expose the shared /backups directory in pgAdmin's File Manager, Backup, and Restore dialogs.
SHARED_STORAGE = [
    {
        "name": "Backups",
        "path": "/backups",
        "restricted_access": False,
    }
]
