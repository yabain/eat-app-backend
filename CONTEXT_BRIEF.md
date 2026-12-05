CONTEXT BRIEF
Area: Fullstack (eat-app) - backend (NestJS) + frontend (Angular 16)
Ground truth: 
  - Backend: /Users/flambel/Documents/GitHub/eat-app-backend (NestJS 10.x, Node >=20, Mongoose, JWT + cookies auth, CORS with custom preflight, ValidationPipe global, Swagger docs, uploads as static assets)
  - Frontend: /Users/flambel/Documents/GitHub/eat-app (Angular 16, service worker, core/services, features/* modules, AuthGuard/RoleGuard, Socket.io for yChat, localStorage caching, FRONTEND_ARCHITECTURE.md defines design system)
Backend: 
  - Modular feature structure (auth, users, restaurants, orders, payments, etc.)
  - JWT authentication with passport-jwt, cookie-based session handling
  - ValidationPipe with whitelist/transform, Swagger API docs
  - Uploads via static assets (uploads/ directory)
  - CORS middleware with custom preflight handling before guards/interceptors
Frontend:
  - Core architecture: core/models, core/services, features/* (role-based screens)
  - AuthGuard + RoleGuard protect routes (JWT + RBAC)
  - AuthInterceptor adds Authorization header
  - Socket.io client for yChat real-time messaging
  - LocalStorage caching for chat messages and carts (per restaurant)
  - Design system defined in FRONTEND_ARCHITECTURE.md (tokens, components, state patterns)
Conventions:
  - Backend: reuse existing DTOs, validation patterns, module structure, auth guards
  - Frontend: extend existing services, components, state management patterns; no new design language
Constraints:
  - Backend: Node >=20, NestJS 10.x, MongoDB/Mongoose, JWT security, CORS restrictions
  - Frontend: Angular 16, service worker, localStorage caching, role-based UI
Reuse:
  - Backend: existing AuthModule, UsersModule, OrdersModule, PaymentsModule services
  - Frontend: existing AuthService, OrdersService, CartService, yChatService, shared components
Deviations:
  - None identified - project follows consistent patterns
Open questions:
  - Need to verify exact Mongoose schema structure in backend modules
  - Confirm Angular version details and service worker configuration