class AppError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const bad = (msg) => new AppError(400, msg);
const notFound = (msg = "Kayıt bulunamadı.") => new AppError(404, msg);
module.exports = { AppError, bad, notFound };
