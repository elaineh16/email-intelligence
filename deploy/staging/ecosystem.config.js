module.exports = {
  apps: [
    {
      name: "mail-api-receiver",
      script: "/usr/bin/node",
      args: "--env-file=.env src/receiver.ts",
      interpreter: "none",
      cwd: "/var/www/mail-api.gamblinggala.com/api",

      instances: 1,
      exec_mode: "fork",

      max_memory_restart: "300M",
      autorestart: true,
      min_uptime: "10s",
      max_restarts: 10,
      kill_timeout: 12000,

      env: { NODE_ENV: "production", PORT: "3020", HOST: "127.0.0.1" },

      merge_logs: true,
      log_date_format: "YYYY-MM-DD HH:mm:ss Z",
      out_file: "/var/www/mail-api.gamblinggala.com/api/logs/receiver.out.log",
      error_file: "/var/www/mail-api.gamblinggala.com/api/logs/receiver.err.log"
    },
    {
      name: "mail-api-worker",
      script: "/usr/bin/node",
      args: "--env-file=.env src/worker.ts",
      interpreter: "none",
      cwd: "/var/www/mail-api.gamblinggala.com/api",

      instances: 1,
      exec_mode: "fork",

      max_memory_restart: "300M",
      autorestart: true,
      min_uptime: "10s",
      max_restarts: 10,
      kill_timeout: 12000,

      env: { NODE_ENV: "production" },

      merge_logs: true,
      log_date_format: "YYYY-MM-DD HH:mm:ss Z",
      out_file: "/var/www/mail-api.gamblinggala.com/api/logs/worker.out.log",
      error_file: "/var/www/mail-api.gamblinggala.com/api/logs/worker.err.log"
    },
    {
      name: "mail-api-reconcile",
      script: "/usr/bin/node",
      args: "--env-file=.env src/reconcile.ts",
      interpreter: "none",
      cwd: "/var/www/mail-api.gamblinggala.com/api",

      // One-shot job: exits after each run; PM2 starts it again on the cron schedule.
      instances: 1,
      exec_mode: "fork",
      autorestart: false,
      cron_restart: "17 * * * *",

      env: { NODE_ENV: "production" },

      merge_logs: true,
      log_date_format: "YYYY-MM-DD HH:mm:ss Z",
      out_file: "/var/www/mail-api.gamblinggala.com/api/logs/reconcile.out.log",
      error_file: "/var/www/mail-api.gamblinggala.com/api/logs/reconcile.err.log"
    },
    {
      name: "mail-api-backup",
      script: "/usr/bin/node",
      args: "--env-file=.env src/backup.ts",
      interpreter: "none",
      cwd: "/var/www/mail-api.gamblinggala.com/api",

      // One-shot daily encrypted dump at 02:40 server time.
      instances: 1,
      exec_mode: "fork",
      autorestart: false,
      cron_restart: "40 2 * * *",

      env: { NODE_ENV: "production" },

      merge_logs: true,
      log_date_format: "YYYY-MM-DD HH:mm:ss Z",
      out_file: "/var/www/mail-api.gamblinggala.com/api/logs/backup.out.log",
      error_file: "/var/www/mail-api.gamblinggala.com/api/logs/backup.err.log"
    },
    {
      name: "mail-api-watchdog",
      script: "/usr/bin/node",
      args: "--env-file=.env src/watchdog.ts",
      interpreter: "none",
      cwd: "/var/www/mail-api.gamblinggala.com/api",

      // One-shot health check every 10 minutes; sends a Telegram alert when something needs attention.
      instances: 1,
      exec_mode: "fork",
      autorestart: false,
      cron_restart: "*/10 * * * *",

      env: { NODE_ENV: "production" },

      merge_logs: true,
      log_date_format: "YYYY-MM-DD HH:mm:ss Z",
      out_file: "/var/www/mail-api.gamblinggala.com/api/logs/watchdog.out.log",
      error_file: "/var/www/mail-api.gamblinggala.com/api/logs/watchdog.err.log"
    }
  ]
};
