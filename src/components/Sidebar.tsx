import type { RefObject } from 'react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useFocusTrap } from '../hooks/useFocusTrap';
import { hasRemoteBackend } from '../services/paperAssistant';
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
  categoryCounts?: Record<string, number>;
  totalPapersCount?: number;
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
  categoryCounts,
  totalPapersCount,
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
  const dropdownRef = useRef<HTMLDivElement>(null);
  const brandId = useId();
  const listboxId = useId();
  const [catOpen, setCatOpen] = useState(false);

  const catOptions = useMemo(
    () => [
      { value: 'all', label: 'All categories', count: totalPapersCount },
      ...categories.map((cat) => ({ value: cat, label: cat, count: categoryCounts?.[cat] })),
    ],
    [categories, categoryCounts, totalPapersCount],
  );
  const activeCatOption = catOptions.find((o) => o.value === selectedCategory) ?? catOptions[0];
  const [activeOptionIdx, setActiveOptionIdx] = useState(0);

  useEffect(() => {
    if (!catOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setCatOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [catOpen]);

  const openCategoryMenu = () => {
    const idx = Math.max(
      0,
      catOptions.findIndex((o) => o.value === selectedCategory),
    );
    setActiveOptionIdx(idx);
    setCatOpen(true);
  };

  const handleCategoryKeyDown = (event: React.KeyboardEvent) => {
    if (!catOpen) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        openCategoryMenu();
      }
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      setCatOpen(false);
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveOptionIdx((prev) => (prev + 1) % catOptions.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveOptionIdx((prev) => (prev <= 0 ? catOptions.length - 1 : prev - 1));
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      const chosen = catOptions[activeOptionIdx];
      if (chosen) {
        setCatOpen(false);
        handleCategorySelect(chosen.value);
      }
    }
  };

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

      <div className="sidebar-categories" ref={dropdownRef}>
        <span className="sidebar-section-label" id="categories-label">
          Category
        </span>
        <div className="cat-dropdown">
          <button
            id="sidebar-category-select"
            type="button"
            className={`cat-trigger ${catOpen ? 'is-open' : ''}`}
            aria-haspopup="listbox"
            aria-expanded={catOpen}
            aria-controls={listboxId}
            aria-labelledby="categories-label sidebar-category-select"
            onClick={() => (catOpen ? setCatOpen(false) : openCategoryMenu())}
            onKeyDown={handleCategoryKeyDown}
          >
            <span className="cat-trigger-label">{activeCatOption.label}</span>
            <span className="cat-trigger-meta">
              {typeof activeCatOption.count === 'number' && (
                <span className="cat-count">{activeCatOption.count}</span>
              )}
              <span className="cat-caret" aria-hidden="true">
                {catOpen ? '▴' : '▾'}
              </span>
            </span>
          </button>

          {catOpen && (
            <ul
              id={listboxId}
              className="cat-menu soft-scroll"
              role="listbox"
              aria-labelledby="categories-label"
              tabIndex={-1}
              onKeyDown={handleCategoryKeyDown}
            >
              {catOptions.map((opt, idx) => {
                const isSelected = opt.value === selectedCategory;
                const isActive = idx === activeOptionIdx;
                return (
                  <li key={opt.value} role="presentation">
                    <button
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      className={`cat-option ${isSelected ? 'is-selected' : ''} ${isActive ? 'is-active' : ''}`}
                      onMouseEnter={() => setActiveOptionIdx(idx)}
                      onClick={() => {
                        setCatOpen(false);
                        handleCategorySelect(opt.value);
                      }}
                    >
                      <span className="cat-option-left">
                        <span className="cat-check" aria-hidden="true">
                          {isSelected ? '✓' : ''}
                        </span>
                        <span>{opt.label}</span>
                      </span>
                      {typeof opt.count === 'number' && (
                        <span className="cat-count">{opt.count}</span>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>

      <div className="sidebar-bottom">
        {hasRemoteBackend && (
          <div className="sidebar-progress">
            <span>{reviewedToday} reviewed today</span>
          </div>
        )}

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
