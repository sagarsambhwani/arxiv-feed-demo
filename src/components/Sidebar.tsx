import type { RefObject } from 'react';
import { useId, useRef } from 'react';
import { useFocusTrap } from '../hooks/useFocusTrap';
import type { FeedFilter, ThemeMode, UserProfile } from '../types/paper';
import {
  CloseIcon,
  MoonIcon,
  SearchIcon,
  SidebarIcon,
  SlidersIcon,
  SunIcon,
} from './Icons';

interface SidebarProps {
  profile: UserProfile;
  filter: FeedFilter;
  favoritesCount: number;
  reviewedToday: number;
  categories: string[];
  selectedCategory: string;
  theme: ThemeMode;
  hasCustomPrefs: boolean;
  isMobile: boolean;
  inert?: boolean;
  collapseButtonRef: RefObject<HTMLButtonElement | null>;
  restoreFocusRef?: RefObject<HTMLButtonElement | null>;
  onSelectProfile: (profileId: string) => void;
  onSelectFilter: (filter: FeedFilter) => void;
  onSelectCategory: (category: string) => void;
  onOpenSearch: () => void;
  onOpenPreferences: () => void;
  onOpenSystems?: () => void;
  onToggleTheme: () => void;
  onToggleSidebar: () => void;
}

export function Sidebar({
  profile,
  filter,
  favoritesCount,
  reviewedToday,
  categories,
  selectedCategory,
  theme,
  hasCustomPrefs,
  isMobile,
  inert = false,
  collapseButtonRef,
  restoreFocusRef,
  onSelectProfile: _onSelectProfile,
  onSelectFilter,
  onSelectCategory,
  onOpenSearch,
  onOpenPreferences,
  onOpenSystems,
  onToggleTheme,
  onToggleSidebar,
}: SidebarProps) {
  const navRef = useRef<HTMLElement>(null);
  const brandId = useId();

  useFocusTrap(isMobile, navRef, onToggleSidebar, { restoreFocusRef });

  const handleNavSelect = (nextFilter: FeedFilter) => {
    onSelectFilter(nextFilter);
    if (isMobile) onToggleSidebar();
  };

  const handleCategorySelect = (cat: string) => {
    onSelectCategory(cat);
    if (isMobile) onToggleSidebar();
  };

  const navContent = (
    <nav
      ref={navRef}
      id="sidebar-panel"
      className={`sidebar ${isMobile ? 'sidebar--drawer' : ''}`}
      role={isMobile ? 'dialog' : undefined}
      aria-modal={isMobile ? true : undefined}
      aria-labelledby={isMobile ? brandId : undefined}
      aria-label={isMobile ? undefined : 'Primary'}
      inert={!isMobile && inert ? true : undefined}
      tabIndex={isMobile ? -1 : undefined}
    >
      <div className="sidebar-header">
        <span id={brandId} className="sidebar-brand">
          ArXiv Feed
        </span>

        <div className="sidebar-header-actions">
          <button
            type="button"
            className="icon-btn icon-btn--subtle icon-btn--sm"
            aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            title={theme === 'dark' ? 'Light theme' : 'Dark theme'}
            onClick={onToggleTheme}
          >
            {theme === 'dark' ? <SunIcon width={18} height={18} /> : <MoonIcon width={18} height={18} />}
          </button>
          <button
            ref={collapseButtonRef}
            type="button"
            className="icon-btn icon-btn--subtle icon-btn--sm"
            aria-label={isMobile ? 'Close menu' : 'Collapse sidebar'}
            aria-controls="sidebar-panel"
            aria-expanded="true"
            onClick={onToggleSidebar}
          >
            {isMobile ? <CloseIcon /> : <SidebarIcon />}
          </button>
        </div>
      </div>

      {/* Single generic reader profile for the static public demo */}
      <div className="profile-badge" aria-label={`Active reader profile: ${profile.name}`}>
        <span className="profile-avatar" aria-hidden="true">
          {profile.initial}
        </span>
        <span className="profile-badge-name">{profile.name}</span>
        <span className="demo-notice-pill">Demo</span>
      </div>

      <button
        type="button"
        className="sidebar-search-btn"
        aria-label="Search papers and queue"
        onClick={() => {
          onOpenSearch();
          if (isMobile) onToggleSidebar();
        }}
      >
        <SearchIcon width={16} height={16} />
        <span>Search papers…</span>
        <kbd className="kbd-hint">/</kbd>
      </button>

      <ul className="sidebar-nav" role="list">
        <li>
          <button
            type="button"
            className={`nav-pill ${filter === 'feed' ? 'is-active' : ''}`}
            aria-current={filter === 'feed' ? 'page' : undefined}
            onClick={() => handleNavSelect('feed')}
          >
            Feed
          </button>
        </li>
        <li>
          <button
            type="button"
            className={`nav-pill nav-pill--subtle ${filter === 'favorites' ? 'is-active' : ''}`}
            aria-current={filter === 'favorites' ? 'page' : undefined}
            onClick={() => handleNavSelect('favorites')}
          >
            Favorites ({favoritesCount})
          </button>
        </li>
      </ul>

      <div className="sidebar-categories">
        <p className="sidebar-section-label" id="categories-label">
          Categories
        </p>
        <div className="category-chips" role="group" aria-labelledby="categories-label">
          <button
            type="button"
            className={`category-chip ${selectedCategory === 'all' ? 'is-selected' : ''}`}
            aria-pressed={selectedCategory === 'all'}
            onClick={() => handleCategorySelect('all')}
          >
            All
          </button>
          {categories.map((cat) => (
            <button
              key={cat}
              type="button"
              className={`category-chip ${selectedCategory === cat ? 'is-selected' : ''}`}
              aria-pressed={selectedCategory === cat}
              onClick={() => handleCategorySelect(cat)}
            >
              {cat}
            </button>
          ))}
        </div>
      </div>

      <div className="sidebar-bottom">
        <div className="sidebar-progress">
          <span>{reviewedToday} reviewed today</span>
        </div>

        <button
          type="button"
          className="sidebar-prefs-btn"
          onClick={() => {
            onOpenPreferences();
            if (isMobile) onToggleSidebar();
          }}
        >
          <SlidersIcon width={16} height={16} />
          <span>{hasCustomPrefs ? 'Edit topics & keywords' : 'Customize feed'}</span>
        </button>

        {onOpenSystems && (
          <button
            type="button"
            className="sidebar-systems-btn"
            onClick={() => {
              onOpenSystems();
              if (isMobile) onToggleSidebar();
            }}
          >
            <span>How it runs</span>
            <span className="sidebar-systems-tag">metrics</span>
          </button>
        )}
      </div>
    </nav>
  );

  if (isMobile) {
    return (
      <div className="overlay-backdrop" role="presentation" onClick={onToggleSidebar}>
        <div className="drawer-slot" onClick={(e) => e.stopPropagation()}>
          {navContent}
        </div>
      </div>
    );
  }

  return navContent;
}
