import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { Home, Login, Signup, ForgotPassword, Pricing, Privacy, Terms, Blog, BlogPost, Mcp, AuthCallback, Referral, ProtectedRoute, Dashboard, Editor, Account, CheckoutSuccess, NotFound } from './pages';

export default function App() {
  return (
    <BrowserRouter>
      <Routes>
        {/* Public routes */}
        <Route path="/" element={<Home />} />
        <Route path="/login" element={<Login />} />
        <Route path="/signup" element={<Signup />} />
        <Route path="/forgot-password" element={<ForgotPassword />} />
        <Route path="/pricing" element={<Pricing />} />
        <Route path="/privacy" element={<Privacy />} />
        <Route path="/terms" element={<Terms />} />
        <Route path="/blog" element={<Blog />} />
        <Route path="/blog/:slug" element={<BlogPost />} />
        <Route path="/mcp" element={<Mcp />} />
        <Route path="/docs" element={<Navigate to="/mcp" replace />} />
        <Route path="/auth/callback" element={<AuthCallback />} />
        <Route path="/r/:code" element={<Referral />} />

        {/* Signed-in only */}
        <Route element={<ProtectedRoute />}>
          <Route path="/dashboard" element={<Dashboard />} />
          <Route path="/editor" element={<Editor />} />
          <Route path="/downloads" element={<Dashboard />} />
          <Route path="/account" element={<Account />} />
          <Route path="/checkout/success" element={<CheckoutSuccess />} />
        </Route>

        <Route path="*" element={<NotFound />} />
      </Routes>
    </BrowserRouter>
  );
}
