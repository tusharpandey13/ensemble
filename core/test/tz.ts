// Imported first by every test file: fixes the local timezone so fixtures that read local time
// (in this process, and in every child that inherits the environment) give the same result anywhere.
// A test that needs another zone sets TZ in its own child env.
process.env.TZ = "UTC";
