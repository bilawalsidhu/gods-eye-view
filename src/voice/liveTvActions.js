const LAYER_ID = 'live-tv';

function summary(layer, dataManager) {
  const state = layer?.getUIState?.() || {};
  return {
    layerEnabled: dataManager?.isEnabled?.(LAYER_ID) === true,
    countryCode: state.countryCode || null,
    country:
      state.countries?.find((row) => row.code === state.countryCode)?.name ||
      null,
    channel: state.currentChannel?.name || null,
    playbackState: state.playbackState || 'idle',
    muted: state.muted === true,
    volume: Number.isFinite(state.volume)
      ? Math.round(state.volume * 100)
      : null,
  };
}

function failure(error, layer, dataManager) {
  return {
    ok: false,
    action: 'control_live_tv',
    error,
    ...summary(layer, dataManager),
  };
}

/** Execute one voice/chat action and confirm only the state that actually landed. */
export async function controlLiveTv(dataManager, args = {}, options = {}) {
  const action = String(args.action || '')
    .trim()
    .toLowerCase();
  const layer = dataManager?.layers?.get?.(LAYER_ID)?.module;
  if (!layer)
    return failure('Live TV layer is unavailable', layer, dataManager);

  const setEnabled = async (enabled) => {
    if (options.signal?.aborted) return false;
    try {
      await dataManager.setEnabled(LAYER_ID, enabled, {
        origin: 'voice',
        ...(options.signal ? { signal: options.signal } : {}),
      });
    } catch (error) {
      return failure(
        error instanceof Error ? error.message : String(error),
        layer,
        dataManager,
      );
    }
    const state = layer.getUIState();
    return (
      dataManager.isEnabled(LAYER_ID) === enabled &&
      state.enabled === enabled &&
      (!enabled || (!state.loading && !state.error))
    );
  };

  if (action === 'enable' || action === 'disable') {
    const enabled = action === 'enable';
    const applied = await setEnabled(enabled);
    if (typeof applied === 'object') return applied;
    if (!applied)
      return failure(
        `Live TV could not be ${enabled ? 'enabled' : 'disabled'}`,
        layer,
        dataManager,
      );
    return {
      ok: true,
      action: 'control_live_tv',
      ...summary(layer, dataManager),
    };
  }

  if (action === 'status')
    return {
      ok: true,
      action: 'control_live_tv',
      ...summary(layer, dataManager),
    };

  if (action === 'volume') {
    const volumePct = Number(args.volumePct);
    if (!Number.isFinite(volumePct) || volumePct < 0 || volumePct > 100)
      return failure(
        'Live TV volume must be from 0 to 100',
        layer,
        dataManager,
      );
    if (!layer.setVolume(volumePct / 100))
      return failure('Live TV volume could not be applied', layer, dataManager);
    return {
      ok: true,
      action: 'control_live_tv',
      ...summary(layer, dataManager),
    };
  }

  if (action === 'mute' || action === 'unmute') {
    const muted = action === 'mute';
    if (!layer.setMuted(muted) || layer.getUIState().muted !== muted)
      return failure(`Live TV could not be ${action}d`, layer, dataManager);
    return {
      ok: true,
      action: 'control_live_tv',
      ...summary(layer, dataManager),
    };
  }

  if (action === 'stop') {
    const stopped = await layer.stopPlayback();
    if (!stopped || layer.getUIState().playbackState !== 'idle')
      return failure('Live TV playback did not stop', layer, dataManager);
    return {
      ok: true,
      action: 'control_live_tv',
      ...summary(layer, dataManager),
    };
  }

  if (action === 'pause' || action === 'resume') {
    const expected = action === 'pause' ? 'paused' : 'playing';
    const changed =
      action === 'pause'
        ? await layer.pausePlayback()
        : await layer.resumePlayback();
    if (!changed || layer.getUIState().playbackState !== expected)
      return failure(
        `Live TV could not ${action} playback`,
        layer,
        dataManager,
      );
    return {
      ok: true,
      action: 'control_live_tv',
      ...summary(layer, dataManager),
    };
  }

  if (action === 'play') {
    const enabled = await setEnabled(true);
    if (typeof enabled === 'object') return enabled;
    if (!enabled)
      return failure(
        'Live TV could not be enabled or its catalog is unavailable',
        layer,
        dataManager,
      );

    let country = null;
    if (args.country) {
      if (!layer.selectCountry(args.country))
        return failure(
          `No Live TV channels are indexed for ${args.country}`,
          layer,
          dataManager,
        );
      country = layer.getUIState().countryCode;
    }
    const category = String(args.category || 'all')
      .trim()
      .toLocaleLowerCase();
    if (category !== 'all' && !layer.getUIState().categories.includes(category))
      return failure(
        `No Live TV channels use the ${args.category} category`,
        layer,
        dataManager,
      );
    layer.setCategory(category);

    const requestedChannel = String(args.channelQuery || '').trim();
    let channel = requestedChannel
      ? layer.findChannel(requestedChannel, {
          countryCode: country || '',
          category,
        })
      : layer.getUIState().channels[0];
    if (!channel)
      return failure(
        requestedChannel
          ? `No matching Live TV channel was found for ${requestedChannel}`
          : 'No Live TV channel matches the requested country and category',
        layer,
        dataManager,
      );
    if (!layer.selectCountry(channel.countryCode))
      return failure(
        'The channel country could not be selected',
        layer,
        dataManager,
      );
    try {
      const played = await layer.playChannel(channel.id);
      if (!played || layer.getUIState().playbackState !== 'playing')
        return failure(
          'The selected TV broadcast did not start playing',
          layer,
          dataManager,
        );
    } catch (error) {
      return failure(
        error instanceof Error ? error.message : String(error),
        layer,
        dataManager,
      );
    }
    return {
      ok: true,
      action: 'control_live_tv',
      ...summary(layer, dataManager),
    };
  }

  if (action === 'next' || action === 'previous' || action === 'next_working') {
    try {
      const played = await layer.nextChannel({
        direction: action === 'previous' ? -1 : 1,
        workingOnly: true,
      });
      if (!played || layer.getUIState().playbackState !== 'playing')
        return failure(
          'No working Live TV channel was found',
          layer,
          dataManager,
        );
    } catch (error) {
      return failure(
        error instanceof Error ? error.message : String(error),
        layer,
        dataManager,
      );
    }
    return {
      ok: true,
      action: 'control_live_tv',
      ...summary(layer, dataManager),
    };
  }

  return failure(
    `Unknown Live TV action: ${action || '(empty)'}`,
    layer,
    dataManager,
  );
}
