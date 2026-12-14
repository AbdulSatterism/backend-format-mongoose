# Backend Format Mongoose - REST API Documentation

A robust and scalable backend application built with Express.js, TypeScript, MongoDB, and Mongoose. It provides authentication, user management, social login and Stripe subscriptions, with Redis, RabbitMQ and Docker. Design and rules for new code: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

---

## 📋 Table of Contents

- [Features](#features)
- [Tech Stack](#tech-stack)
- [Getting Started](#getting-started)
- [API Documentation](#api-documentation)
  - [Authentication Routes](#authentication-routes)
  - [User Routes](#user-routes)
- [Response Format](#response-format)
- [Error Handling](#error-handling)

---

## ✨ Features

- 🔐 JWT-based authentication
- 👤 User management with role-based access control (RBAC)
- 📧 Email verification with OTP
- 🔑 Password reset functionality
- 🌐 Social authentication (Google, Facebook, Apple)
- 📁 File upload support
- 🛡️ Comprehensive error handling
- ✅ Request validation with Zod
- 📊 Query builder for filtering and pagination
- 🔄 Rotating refresh tokens and sessions that can be revoked (Redis)
- 🚦 Distributed rate limiting (Redis)
- 📨 Background jobs with retries and dead-letter queues (RabbitMQ)
- 💳 Stripe subscriptions
- 🐳 Docker Compose stack

---

## 🛠 Tech Stack

- **Runtime:** Node.js 22.12+ (the Docker image uses 26 LTS)
- **Framework:** Express 5
- **Language:** TypeScript
- **Database:** MongoDB with Mongoose
- **Authentication:** JWT (JSON Web Tokens)
- **Validation:** Zod
- **File Upload:** Multer
- **Email Service:** Nodemailer
- **Cache, sessions, rate limits:** Redis
- **Queue:** RabbitMQ
- **Logging:** Pino (JSON)
- **Tests:** Vitest & Supertest

---

## 🚀 Getting Started

### Configure

```bash
npm install
cp .env.example .env   # then replace the placeholder values
```

### Develop (databases in Docker, app on your machine)

```bash
npm run infra:up       # MongoDB, Redis, RabbitMQ (UI: http://localhost:15672)
npm run db:setup       # indexes and the first admin
npm run dev            # API
npm run dev:worker     # second terminal: emails and Stripe events
```

Without the worker, no emails are sent. If a port is already in use, change
`REDIS_PORT` (or the others) **and** the matching URL in `.env`.

### Run everything in Docker

```bash
docker compose up -d --build
docker compose logs -f api worker
```

This uses the MongoDB container, not the `DATABASE_URL` in your `.env`.

### Check

```bash
docker compose -f compose.test.yaml up -d --wait   # disposable test databases
npm test
npm run lint && npm run typecheck
```

---

## 📚 API Documentation

Base URL: `http://localhost:YOUR_PORT`

---

## 🔐 Authentication Routes

### 1. User Registration

**Endpoint:** `POST /api/v1/user/create-user`

**Description:** Create a new user account. An OTP will be sent to the provided email for verification.

**Request Body:**

```json
{
  "email": "user@example.com",
  "password": "password123",
  "name": "User Name"
}
```

`password`: at least 8 characters. `name` is optional.

**Success Response (200 OK):**

```json
{
  "success": true,
  "message": "Please check your email to verify your account."
}
```

---

### 2. Verify Email

**Endpoint:** `POST /api/v1/auth/verify-email`

**Description:** Check the 6-digit code from an email. After registration it logs the user in (response below). After `forgot-password` it returns only `{ "reset_token": "..." }`, for use with `reset-password`.

Codes are valid for 10 minutes. After 10 wrong attempts, that client is blocked for an hour.

**Request Body:**

```json
{
  "email": "user@example.com",
  "one_time_code": 123456
}
```

**Success Response (200 OK):**

```json
{
  "success": true,
  "message": "Your email has been successfully verified.",
  "data": {
    "user": {
      "_id": "user_id",
      "email": "user@example.com",
      "name": "User Name",
      "role": "USER",
      "image": "",
      "is_deleted": false,
      "verified": true,
      "created_at": "2025-01-01T00:00:00.000Z",
      "updated_at": "2025-01-01T00:00:00.000Z"
    },
    "access_token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
    "refresh_token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9..."
  }
}
```

---

### 3. Resend OTP

**Endpoint:** `POST /api/v1/auth/resend-otp`

**Description:** Resend the registration code. Limited to one email per minute and 5 per hour. The answer is the same whether or not the account exists.

**Request Body:**

```json
{
  "email": "user@example.com"
}
```

**Success Response (200 OK):**

```json
{
  "success": true,
  "message": "If this email is waiting for verification, we sent a code to it"
}
```

---

### 4. User Login

**Endpoint:** `POST /api/v1/auth/login`

**Description:** Login with email and password. The email must be verified (otherwise 403).

**Request Body:**

```json
{
  "email": "user@example.com",
  "password": "password123"
}
```

**Success Response (200 OK):**

```json
{
  "success": true,
  "message": "User login successfully",
  "data": {
    "user": {
      "_id": "user_id",
      "email": "user@example.com",
      "name": "User Name",
      "role": "USER",
      "image": "",
      "is_deleted": false,
      "verified": true,
      "created_at": "2025-01-01T00:00:00.000Z",
      "updated_at": "2025-01-01T00:00:00.000Z"
    },
    "access_token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
    "refresh_token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9..."
  }
}
```

**Note:** Refresh token is also set in HTTP-only cookie.

---

### 5. Google Login

**Endpoint:** `POST /api/v1/auth/google-login`

**Description:** Log in with a Google **ID token**, which the server verifies. Requires `GOOGLE_CLIENT_IDS`.

**Request Body:**

```json
{
  "id_token": "google_id_token_here"
}
```

**Success Response (200 OK):**

```json
{
  "success": true,
  "message": "User login successfully",
  "data": {
    "access_token": "jwt_token",
    "refresh_token": "jwt_refresh_token",
    "user": {
      "_id": "user_id",
      "email": "user@example.com",
      "name": "User Name",
      "google_id": "google_user_id",
      "role": "USER"
    }
  }
}
```

---

### 6. Facebook Login

**Endpoint:** `POST /api/v1/auth/facebook-login`

**Description:** Authenticate using Facebook OAuth. Requires `FACEBOOK_APP_ID` and `FACEBOOK_APP_SECRET`. Facebook does not vouch for emails, so the first login returns 403 and sends a code; confirm it with `verify-email`.

**Request Body:**

```json
{
  "access_token": "facebook_access_token_here"
}
```

**Success Response (200 OK):**

```json
{
  "success": true,
  "message": "User login successfully",
  "data": {
    "access_token": "jwt_token",
    "refresh_token": "jwt_refresh_token",
    "user": {
      "_id": "user_id",
      "email": "user@example.com",
      "name": "User Name",
      "facebook_id": "facebook_user_id",
      "role": "USER"
    }
  }
}
```

---

### 7. Apple Login

**Endpoint:** `POST /api/v1/auth/apple-login`

**Description:** Authenticate using Apple Sign-In. Requires `APPLE_CLIENT_IDS`.

**Request Body:**

```json
{
  "id_token": "apple_id_token_here"
}
```

**Success Response (200 OK):**

```json
{
  "success": true,
  "message": "User login successfully via Apple",
  "data": {
    "access_token": "jwt_token",
    "refresh_token": "jwt_refresh_token",
    "user": {
      "_id": "user_id",
      "email": "user@example.com",
      "name": "User Name",
      "apple_id": "apple_user_id",
      "role": "USER"
    }
  }
}
```

---

### 8. Refresh Tokens

**Endpoint:** `POST /api/v1/auth/refresh-token` (alias: `/access-token`)

**Description:** Get a new access token **and a new refresh token**. Each refresh token works once, so store the new one. Reusing an old one ends the session.

**Request Body:** `{ "token": "refresh_token_here" }`, or an empty body to use the HTTP-only cookie.

**Success Response (200 OK):**

```json
{
  "success": true,
  "message": "Generate Access Token successfully",
  "data": {
    "access_token": "new_jwt_access_token",
    "refresh_token": "new_jwt_refresh_token"
  }
}
```

---

### 9. Logout

**Endpoints:** `POST /api/v1/auth/logout` (this device), `POST /api/v1/auth/logout-all` (all devices)

**Headers:** `Authorization: Bearer <access_token>`

---

### 10. Forgot Password

**Endpoint:** `POST /api/v1/auth/forgot-password`

**Description:** Request password reset OTP via email.

**Request Body:**

```json
{
  "email": "user@example.com"
}
```

**Success Response (200 OK):**

```json
{
  "success": true,
  "message": "If an account exists for this email, we sent a code to it"
}
```

---

### 11. Reset Password

**Endpoint:** `POST /api/v1/auth/reset-password`

**Description:** Set a new password with the `reset_token` from `verify-email`. Logs out all devices.

**Headers:**

```
Authorization: Bearer <reset_token>
```

**Request Body:**

```json
{
  "newPassword": "newPassword123"
}
```

**Success Response (200 OK):**

```json
{
  "success": true,
  "message": "Password reset successfully",
  "data": null
}
```

---

### 12. Change Password

**Endpoint:** `POST /api/v1/auth/change-password`

**Description:** Change password for authenticated user. Logs out all other devices.

**Headers:**

```
Authorization: Bearer <access_token>
```

**Request Body:**

```json
{
  "currentPassword": "oldPassword123",
  "newPassword": "newPassword123"
}
```

**Success Response (200 OK):**

```json
{
  "success": true,
  "message": "Password changed successfully"
}
```

**Authentication Required:** Yes (USER, ADMIN)

---

### 13. Delete Account

**Endpoint:** `DELETE /api/v1/auth/delete-account`

**Description:** Permanently delete the account. Also deletes the Stripe customer, which cancels any subscription immediately.

**Headers:**

```
Authorization: Bearer <access_token>
```

**Success Response (200 OK):**

```json
{
  "success": true,
  "message": "Account Deleted successfully",
  "data": null
}
```

**Authentication Required:** Yes (USER only)

---

## 👥 User Routes

### 1. Get User Profile

**Endpoint:** `GET /api/v1/user/profile`

**Description:** Get authenticated user's profile.

**Headers:**

```
Authorization: Bearer <access_token>
```

**Success Response (200 OK):**

```json
{
  "success": true,
  "message": "Profile data retrieved successfully",
  "data": {
    "_id": "user_id",
    "name": "User Name",
    "email": "user@example.com",
    "role": "USER",
    "gender": "MALE",
    "image": "image_url",
    "verified": true,
    "created_at": "2025-01-01T00:00:00.000Z",
    "updated_at": "2025-01-01T00:00:00.000Z"
  }
}
```

**Authentication Required:** Yes (USER, ADMIN)

---

### 2. Update Profile

**Endpoint:** `PATCH /api/v1/user/update-profile`

**Description:** Update user profile information.

**Headers:**

```
Authorization: Bearer <access_token>
Content-Type: multipart/form-data
```

**Request Body (Form Data):**

```
name: "Updated Name"          (optional)
phone: "+8801700000000"       (optional)
gender: MALE | FEMALE | OTHERS (optional)
image: <image_file>           (optional, max 10MB, stored as WebP)
```

**Success Response (200 OK):**

```json
{
  "success": true,
  "message": "Profile updated successfully",
  "data": {
    "_id": "user_id",
    "name": "Updated Name",
    "email": "user@example.com",
    "role": "USER",
    "image": "/images/3f0c9a52-....webp",
    "verified": true
  }
}
```

**Authentication Required:** Yes (USER, ADMIN)

---

### 3. Get All Users (Admin Only)

**Endpoint:** `GET /api/v1/user/all-user`

**Description:** Get all users with pagination and filtering.

**Headers:**

```
Authorization: Bearer <admin_access_token>
```

**Query Parameters:**

- `page` (optional): Page number (default: 1)
- `limit` (optional): Items per page (default: 10, max: 100)
- `searchTerm` (optional): Search by name or email
- `sortBy` (optional): created_at, name or email
- `sortOrder` (optional): asc or desc

**Example Request:**

```
GET /api/v1/user/all-user?page=1&limit=10&sortBy=created_at&sortOrder=desc
```

**Success Response (200 OK):**

```json
{
  "success": true,
  "message": "all user retrieved successfully",
  "meta": {
    "page": 1,
    "limit": 10,
    "total_data_page": 3,
    "total_data": 25
  },
  "data": [
    {
      "_id": "user_id_1",
      "name": "User One",
      "email": "user1@example.com",
      "role": "USER",
      "verified": true,
      "created_at": "2025-01-01T00:00:00.000Z"
    },
    {
      "_id": "user_id_2",
      "name": "User Two",
      "email": "user2@example.com",
      "role": "USER",
      "verified": true,
      "created_at": "2025-01-02T00:00:00.000Z"
    }
  ]
}
```

**Authentication Required:** Yes (ADMIN only)

---

### 4. Get Single User (Admin Only)

**Endpoint:** `GET /api/v1/user/get-single-user/:id`

**Description:** Get specific user details by ID.

**Headers:**

```
Authorization: Bearer <admin_access_token>
```

**URL Parameters:**

- `id`: User ID

**Example Request:**

```
GET /api/v1/user/get-single-user/507f1f77bcf86cd799439011
```

**Success Response (200 OK):**

```json
{
  "success": true,
  "message": "User retrived successfully",
  "data": {
    "_id": "507f1f77bcf86cd799439011",
    "name": "John Doe",
    "email": "john@example.com",
    "role": "USER",
    "gender": "MALE",
    "image": "image_url",
    "verified": true,
    "created_at": "2025-01-01T00:00:00.000Z",
    "updated_at": "2025-01-01T00:00:00.000Z"
  }
}
```

**Authentication Required:** Yes (ADMIN only)

---

### 5. Search User by Phone

**Endpoint:** `GET /api/v1/user/user-search`

**Description:** Find users by their exact phone number. Returns public fields only.

**Headers:**

```
Authorization: Bearer <access_token>
```

**Query Parameters:**

- `searchTerm`: Phone number to search

**Example Request:**

```
GET /api/v1/user/user-search?searchTerm=1234567890
```

**Success Response (200 OK):**

```json
{
  "success": true,
  "message": "get user by searching phone number",
  "data": [
    {
      "_id": "user_id",
      "name": "User Name",
      "image": "image_url"
    }
  ]
}
```

**Authentication Required:** Yes (USER, ADMIN)

---

## 📤 Response Format

All API responses follow a consistent format:

### Success Response

```json
{
  "success": true,
  "message": "Operation successful message",
  "data": {} // or [] or null
}
```

### Success Response with Pagination

```json
{
  "success": true,
  "message": "Data retrieved successfully",
  "meta": {
    "page": 1,
    "limit": 10,
    "total_data_page": 5,
    "total_data": 50
  },
  "data": []
}
```

---

## ❌ Error Handling

### Error Response Format

```json
{
  "success": false,
  "message": "Error message",
  "errorSources": [
    {
      "path": "field_name",
      "message": "Detailed error message"
    }
  ],
  "request_id": "use this to find the request in the logs"
}
```

### Common Error Status Codes

| Status Code | Description                                             |
| ----------- | ------------------------------------------------------- |
| 400         | Bad Request - Invalid input data                        |
| 401         | Unauthorized - Invalid or missing authentication        |
| 403         | Forbidden - Insufficient permissions                    |
| 404         | Not Found - Resource doesn't exist                      |
| 409         | Conflict - Duplicate entry (e.g., email already exists) |
| 429         | Too Many Requests - Rate limit reached                  |
| 500         | Internal Server Error - Server-side error               |

### Example Error Responses

**Validation Error (400):**

```json
{
  "success": false,
  "message": "Validation Error",
  "errorSources": [
    {
      "path": "email",
      "message": "Invalid email address"
    },
    {
      "path": "password",
      "message": "Password must have at least 8 characters"
    }
  ]
}
```

**Unauthorized Error (401):**

```json
{
  "success": false,
  "message": "Unauthorized access",
  "errorSources": [
    {
      "path": "",
      "message": "You are not authorized to access this resource"
    }
  ]
}
```

**Duplicate Error (409):**

```json
{
  "success": false,
  "message": "Email already exists!",
  "errorSources": [
    {
      "path": "email",
      "message": "This email is already registered"
    }
  ]
}
```

---

## 🔒 Authentication

Most endpoints require authentication using JWT tokens. Include the access token in the Authorization header:

```
Authorization: Bearer <your_access_token>
```

### User Roles

- **USER**: Regular user with standard permissions
- **ADMIN**: Administrator with elevated permissions

---

## 📝 Notes

1. **OTP Expiration**: OTP codes expire after 10 minutes
2. **Refresh Token**: Stored in HTTP-only cookies for security
3. **File Uploads**: Images are stored in `uploads/images/` and served from `/images/...`
4. **Stripe webhook**: `POST /api/v1/subscriptions/webhook` (or the older `/subscription`)
5. **Email Service**: Requires SMTP configuration and a running worker

---

## 🤝 Contributing

Feel free to submit issues and pull requests for improvements.

---

## 📄 License

ISC

---

## 👤 Author

Abdul Satter

---

**Happy Coding! 🚀**
