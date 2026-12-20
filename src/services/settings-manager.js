const fs = require('fs');
const path = require('path');
const config = require('../config');

class SettingsManager {
  constructor() {
    this.dataDir = config.DATA_DIR;
    this.settingsDir = path.join(this.dataDir, 'settings');
    this.cacheDir = path.join(this.dataDir, 'cache');
    
    this.ensureDirectories();
  }

  ensureDirectories() {
    fs.mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(this.settingsDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(this.cacheDir, { recursive: true, mode: 0o700 });
  }

  getSettingsPath(userId) {
    return path.join(this.settingsDir, `${userId}.json`);
  }

  getCachePath(userId, resumeId) {
    return path.join(this.cacheDir, `${userId}_${resumeId}.json`);
  }

  getDefaultSettings() {
    return {
      accessMode: 'limit',
      dailyContactLimit: 10,
      contactUsageToday: 0,
      viewCountToday: 0,
      lastReset: new Date().toISOString().split('T')[0],
      createdAt: new Date().toISOString(),
      aiSettings: {
        enabled: false,
        provider: null,
        apiKey: null,
        model: null,
        prompt: null,
        maxResumes: 20,
        requirements: null
      }
    };
  }

  getUserSettings(userId) {
    const file = this.getSettingsPath(userId);
    
    if (fs.existsSync(file)) {
      try {
        const data = JSON.parse(fs.readFileSync(file, 'utf8'));
        return this.checkAndResetLimits(userId, data);
      } catch (e) {
        console.error('Unable to read settings');
      }
    }
    
    return this.getDefaultSettings();
  }

  saveUserSettings(userId, settings) {
    const file = this.getSettingsPath(userId);
    const data = {
      ...settings,
      updatedAt: new Date().toISOString()
    };
    fs.writeFileSync(file, JSON.stringify(data, null, 2), { mode: 0o600 });
    return data;
  }

  checkAndResetLimits(userId, settings = null) {
    const currentSettings = settings || this.getUserSettings(userId);
    const today = new Date().toISOString().split('T')[0];
    
    if (currentSettings.lastReset !== today) {
      currentSettings.contactUsageToday = 0;
      currentSettings.viewCountToday = 0;
      currentSettings.lastReset = today;
      this.saveUserSettings(userId, currentSettings);
    }
    
    return currentSettings;
  }

  updateAccessMode(userId, accessMode, dailyContactLimit = null) {
    const settings = this.getUserSettings(userId);
    
    settings.accessMode = accessMode;
    
    if (dailyContactLimit !== null) {
      settings.dailyContactLimit = Math.max(1, Math.min(100, parseInt(dailyContactLimit) || 10));
    }
    
    return this.saveUserSettings(userId, settings);
  }

  incrementContactUsage(userId) {
    const settings = this.checkAndResetLimits(userId);
    settings.contactUsageToday++;
    return this.saveUserSettings(userId, settings);
  }

  incrementViewCount(userId) {
    const settings = this.checkAndResetLimits(userId);
    settings.viewCountToday++;
    return this.saveUserSettings(userId, settings);
  }

  getUsageStats(userId) {
    const settings = this.checkAndResetLimits(userId);
    
    return {
      viewsToday: settings.viewCountToday,
      contactsOpenedToday: settings.contactUsageToday,
      contactLimit: settings.dailyContactLimit,
      remainingContacts: Math.max(0, settings.dailyContactLimit - settings.contactUsageToday),
      accessMode: settings.accessMode,
      lastReset: settings.lastReset
    };
  }

  getCachedResume(userId, resumeId) {
    const file = this.getCachePath(userId, resumeId);
    
    if (fs.existsSync(file)) {
      try {
        const data = JSON.parse(fs.readFileSync(file, 'utf8'));
        const cacheAge = Date.now() - new Date(data.cachedAt).getTime();
        const maxAge = 24 * 60 * 60 * 1000;
        
        if (cacheAge < maxAge) {
          return { cached: true, data: data.resume };
        }
        
        fs.unlinkSync(file);
      } catch (e) {
        console.error('Unable to read resume cache');
      }
    }
    
    return { cached: false };
  }

  cacheResume(userId, resumeId, resumeData) {
    const file = this.getCachePath(userId, resumeId);
    
    const cacheData = {
      resume: resumeData,
      resumeId: resumeId,
      cachedAt: new Date().toISOString()
    };
    
    try {
      fs.writeFileSync(file, JSON.stringify(cacheData, null, 2), { mode: 0o600 });
      return true;
    } catch (e) {
      console.error('Unable to write resume cache');
      return false;
    }
  }

  getViewHistory(userId, page = 0, perPage = 20) {
    const cacheFiles = fs.readdirSync(this.cacheDir)
      .filter(f => f.startsWith(`${userId}_`))
      .map(f => {
        try {
          const data = JSON.parse(fs.readFileSync(path.join(this.cacheDir, f), 'utf8'));
          return {
            resumeId: data.resumeId,
            cachedAt: data.cachedAt,
            title: data.resume?.title || 'Без названия',
            name: `${data.resume?.first_name || ''} ${data.resume?.last_name || ''}`.trim()
          };
        } catch (e) {
          return null;
        }
      })
      .filter(Boolean)
      .sort((a, b) => new Date(b.cachedAt) - new Date(a.cachedAt));
    
    const total = cacheFiles.length;
    const start = page * perPage;
    const items = cacheFiles.slice(start, start + perPage);
    
    return { items, total, page, perPage };
  }

  clearCache(userId) {
    const files = fs.readdirSync(this.cacheDir)
      .filter(f => f.startsWith(`${userId}_`));
    
    let cleared = 0;
    for (const file of files) {
      fs.unlinkSync(path.join(this.cacheDir, file));
      cleared++;
    }
    return { cleared };
  }

  getAISettings(userId) {
    const settings = this.getUserSettings(userId);
    return settings.aiSettings || this.getDefaultSettings().aiSettings;
  }

  updateAISettings(userId, aiSettings) {
    const settings = this.getUserSettings(userId);
    settings.aiSettings = aiSettings;
    this.saveUserSettings(userId, settings);
    return aiSettings;
  }

  // Templates management
  getTemplates(userId) {
    const settings = this.getUserSettings(userId);
    return settings.templates || [];
  }

  saveTemplate(userId, name, searchParams) {
    const settings = this.getUserSettings(userId);
    
    if (!settings.templates) {
      settings.templates = [];
    }
    
    const template = {
      id: Date.now().toString(36) + Math.random().toString(36).substr(2, 9),
      name: name,
      params: searchParams,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    
    settings.templates.push(template);
    this.saveUserSettings(userId, settings);
    
    return template;
  }

  updateTemplate(userId, templateId, name, searchParams) {
    const settings = this.getUserSettings(userId);
    
    if (!settings.templates) {
      return null;
    }
    
    const templateIndex = settings.templates.findIndex(t => t.id === templateId);
    if (templateIndex === -1) {
      return null;
    }
    
    settings.templates[templateIndex].name = name || settings.templates[templateIndex].name;
    if (searchParams) {
      settings.templates[templateIndex].params = searchParams;
    }
    settings.templates[templateIndex].updatedAt = new Date().toISOString();
    
    this.saveUserSettings(userId, settings);
    return settings.templates[templateIndex];
  }

  deleteTemplate(userId, templateId) {
    const settings = this.getUserSettings(userId);
    
    if (!settings.templates) {
      return false;
    }
    
    const initialLength = settings.templates.length;
    settings.templates = settings.templates.filter(t => t.id !== templateId);
    
    if (settings.templates.length === initialLength) {
      return false;
    }
    
    this.saveUserSettings(userId, settings);
    return true;
  }

  getTemplate(userId, templateId) {
    const settings = this.getUserSettings(userId);
    
    if (!settings.templates) {
      return null;
    }
    
    return settings.templates.find(t => t.id === templateId) || null;
  }
}

module.exports = new SettingsManager();