import React, { useState } from 'react';
import {
  UserRound,
  ShieldCheck,
  MapPin,
  Phone,
  Mail,
  LogOut
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { Button, Avatar, Badge, ThemeToggle, LanguageSwitcher } from '../../design-system';

export default function AccountView({ onClose }) {
  const { currentUser, logout } = useAuth();
  const [activeTab, setActiveTab] = useState('profile'); // 'profile' | 'settings'

  if (!currentUser) return null;

  return (
    <div className="account-view-container customer-account-workspace" role="region" aria-label="Customer Account Management">
      {/* User Identity Header Card */}
      <div className="account-profile-hero">
        <Avatar name={currentUser.fullName} size="xl" />
        <div className="profile-hero-info">
          <div className="profile-hero-name-row">
            <h3>{currentUser.fullName}</h3>
            <Badge variant="brand" dot={false} className="primary-role-badge">
              CUSTOMER
            </Badge>
          </div>
          <div className="profile-contact-meta">
            {currentUser.phone && (
              <span><Phone size={13} /> {currentUser.phone}</span>
            )}
            {currentUser.email && (
              <span><Mail size={13} /> {currentUser.email}</span>
            )}
            {currentUser.location && (
              <span><MapPin size={13} /> {currentUser.location}</span>
            )}
          </div>
        </div>
      </div>

      {/* Customer-Only Navigation Tabs */}
      <div className="account-sub-nav">
        <button
          type="button"
          className={`account-nav-pill ${activeTab === 'profile' ? 'active' : ''}`}
          onClick={() => setActiveTab('profile')}
        >
          Profile Overview
        </button>
        <button
          type="button"
          className={`account-nav-pill ${activeTab === 'settings' ? 'active' : ''}`}
          onClick={() => setActiveTab('settings')}
        >
          Language & Display
        </button>
      </div>

      {/* Tab 1: Customer Profile Overview */}
      {activeTab === 'profile' && (
        <div className="account-tab-content">
          <div className="account-section-card">
            <h4>Customer Account Details</h4>
            <p className="account-section-sub">Your dedicated ARY Services customer profile for booking local pros and ordering groceries.</p>

            <div className="roles-action-grid">
              <div className="role-status-card active">
                <div className="role-card-header">
                  <UserRound size={18} className="role-icon" />
                  <b>ARY Customer Account</b>
                  <Badge variant="success" dot={false}>Active</Badge>
                </div>
                <p>Browse verified service providers, schedule home visits and order fresh groceries directly from local shops.</p>
              </div>
              <div className="role-status-card">
                <div className="role-card-header">
                  <ShieldCheck size={18} className="role-icon" />
                  <b>Cash on Delivery Security</b>
                </div>
                <p>Protected with 6-digit handover PINs and pay cash directly upon satisfactory completion.</p>
              </div>
            </div>
          </div>

          <div style={{ marginTop: 'var(--space-6)', borderTop: '1px solid var(--border-subtle)', paddingTop: 'var(--space-4)' }}>
            <Button
              variant="danger"
              size="md"
              fullWidth={true}
              onClick={() => { logout(); if (onClose) onClose(); }}
            >
              <LogOut size={15} /> Sign Out of Customer Account
            </Button>
          </div>
        </div>
      )}

      {/* Tab 2: Language & Display Settings */}
      {activeTab === 'settings' && (
        <div className="account-tab-content">
          <div className="account-section-card">
            <h4>Language & Regional Settings</h4>
            <p className="account-section-sub">Choose your preferred marketplace language. All service categories and interface texts will adapt.</p>
            <div style={{ margin: '14px 0' }}>
              <LanguageSwitcher />
            </div>
          </div>

          <div className="account-section-card">
            <h4>Display & Appearance</h4>
            <p className="account-section-sub">Switch between Light mode, Dark mode, or Outdoor Sunlight mode for high-contrast visibility.</p>
            <div style={{ margin: '14px 0' }}>
              <ThemeToggle />
            </div>
          </div>

          <div style={{ marginTop: 'var(--space-6)', borderTop: '1px solid var(--border-subtle)', paddingTop: 'var(--space-4)' }}>
            <Button
              variant="danger"
              size="md"
              fullWidth={true}
              onClick={() => { logout(); if (onClose) onClose(); }}
            >
              <LogOut size={15} /> Sign Out of Customer Account
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
