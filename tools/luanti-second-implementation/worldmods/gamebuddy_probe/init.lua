local world = core.get_worldpath()
local MOD_VERSION = "0.1.0"
local channel = world .. "/gb_channel"
local cmd_dir = channel .. "/cmd"
local reply_dir = channel .. "/reply"
local state_dir = channel .. "/state"

core.mkdir(cmd_dir)
core.mkdir(reply_dir)
core.mkdir(state_dir)

local function write_json(path, value)
  local encoded, err = core.write_json(value)
  if not encoded then return false, err end
  return core.safe_file_write(path, encoded)
end

local function read_text(path)
  local f = io.open(path, "r")
  if not f then return nil end
  local text = f:read("*a")
  f:close()
  return text
end

local world_revision = 0
do
  local raw = read_text(state_dir .. "/world_revision.txt")
  if raw then world_revision = tonumber(raw) or 0 end
end

local function bump_revision()
  world_revision = world_revision + 1
  core.safe_file_write(state_dir .. "/world_revision.txt", tostring(world_revision))
  return world_revision
end

local claimed = nil
local actor = nil
local stopping = false
local processed = {}

local function is_int(v)
  return type(v) == "number" and v == math.floor(v)
end

local function is_num(v)
  return type(v) == "number" and v == v and v ~= math.huge and v ~= -math.huge
end

local function is_num_pos(p)
  return type(p) == "table" and is_num(p.x) and is_num(p.y) and is_num(p.z)
end

local function is_int_pos(p)
  return type(p) == "table" and is_int(p.x) and is_int(p.y) and is_int(p.z)
end

local function pos_copy(p)
  return {x = p.x, y = p.y, z = p.z}
end

core.register_entity("gamebuddy_probe:actor", {
  initial_properties = {
    physical = false,
    collide_with_objects = false,
    visual = "cube",
    visual_size = {x = 0.5, y = 0.5, z = 0.5},
    textures = {"default_dirt.png"},
  },
})

local function observe_node(parameters)
  if not is_int_pos(parameters) then
    return {ok = false, code = "invalid_parameters", detail = "integer x, y, z parameters required"}
  end
  local pos = pos_copy(parameters)
  local node = core.get_node(pos)
  local def = core.registered_nodes[node.name]
  local data = {
    position = pos,
    name = node.name,
    param1 = node.param1 or 0,
    param2 = node.param2 or 0,
    registered = def ~= nil,
    walkable = def ~= nil and def.walkable == true,
    buildable_to = def ~= nil and def.buildable_to == true,
    drawtype = def ~= nil and tostring(def.drawtype) or "unknown",
    stone_group = core.get_item_group(node.name, "stone"),
  }
  return {
    ok = true,
    data = data,
    worldRevision = world_revision,
    rendered = string.format("node %s at (%d,%d,%d)", node.name, pos.x, pos.y, pos.z),
  }
end

local function action_place_node(args)
  if type(args) ~= "table" or not is_int_pos(args) or type(args.node) ~= "string" then
    return {ok = false, code = "invalid_arguments", detail = "integer x, y, z and string node required"}
  end
  if core.registered_nodes[args.node] == nil then
    return {ok = false, code = "unknown_node", detail = "unregistered node: " .. args.node}
  end
  local pos = pos_copy(args)
  local before = core.get_node(pos).name
  local set_ok = core.set_node(pos, {name = args.node})
  local after = core.get_node(pos).name
  local satisfied = set_ok == true and after == args.node
  local changed = before ~= after
  local revision = world_revision
  if satisfied and changed then
    revision = bump_revision()
  end
  local ok = satisfied and changed
  local code = nil
  if not ok then
    code = "postcondition_unsatisfied"
  end
  return {
    ok = true,
    status = ok and "succeeded" or "failed",
    result = {position = pos, before = before, after = after, changed = changed},
    evidence = {
      nativeEvent = "set_node",
      returned = set_ok == true,
      before = before,
      after = after,
      changed = changed,
      worldRevision = revision,
    },
    postcondition = {satisfied = ok},
    worldRevision = revision,
    code = code,
  }
end

local function action_move_entity(args)
  if type(args) ~= "table" or not is_num_pos(args.from) or not is_num_pos(args.to) then
    return {ok = false, code = "invalid_arguments", detail = "numeric from and to positions required"}
  end
  local from = pos_copy(args.from)
  local to = pos_copy(args.to)
  if not actor then
    actor = core.add_entity(from, "gamebuddy_probe:actor")
  end
  if not actor then
    return {ok = false, code = "entity_spawn_failed", detail = "core.add_entity returned nil"}
  end
  if not actor:get_pos() then
    actor = nil
    return {ok = false, code = "entity_invalid", detail = "spawned entity has no position"}
  end
  actor:set_pos(to)
  local actual = actor:get_pos()
  if not actual then
    return {ok = false, code = "entity_move_unverified", detail = "entity position unreadable after set_pos"}
  end
  local actual_pos = {x = actual.x, y = actual.y, z = actual.z}
  local dx = math.abs(actual_pos.x - to.x)
  local dy = math.abs(actual_pos.y - to.y)
  local dz = math.abs(actual_pos.z - to.z)
  local satisfied = dx < 0.001 and dy < 0.001 and dz < 0.001
  local revision = world_revision
  if satisfied then
    revision = bump_revision()
  end
  local code = nil
  if not satisfied then
    code = "postcondition_unsatisfied"
  end
  return {
    ok = true,
    status = satisfied and "succeeded" or "failed",
    result = {from = from, to = to, actual = actual_pos, entityName = "gamebuddy_probe:actor"},
    evidence = {
      nativeEvent = "entity_set_pos",
      from = from,
      to = to,
      actual = actual_pos,
      delta = {x = dx, y = dy, z = dz},
      worldRevision = revision,
    },
    postcondition = {satisfied = satisfied},
    worldRevision = revision,
    code = code,
  }
end

local function handle_request(req)
  local op = req.op
  local payload = req.payload
  if op == "session_claim" then
    if type(payload) ~= "table" then
      return {ok = false, error = "invalid_payload", detail = "payload object required"}
    end
    if claimed then
      return {ok = false, error = "session_already_claimed", detail = "a session is already claimed on this world"}
    end
    local engine_version = core.get_version().string
    if payload.gameVersion ~= engine_version then
      return {
        ok = false,
        error = "game_version_mismatch",
        detail = "expected " .. tostring(engine_version) .. " got " .. tostring(payload.gameVersion),
      }
    end
    if payload.modVersion ~= MOD_VERSION then
      return {
        ok = false,
        error = "mod_version_mismatch",
        detail = "expected " .. MOD_VERSION .. " got " .. tostring(payload.modVersion),
      }
    end
    if type(payload.integrationId) ~= "string" or #payload.integrationId == 0 or #payload.integrationId > 100
      or not payload.integrationId:match("^[A-Za-z0-9_.:%-]+$") then
      return {ok = false, error = "invalid_claim", detail = "integrationId must match the opaque id grammar"}
    end
    local session_id = "ses_" .. payload.integrationId .. "_1"
    claimed = {
      sessionId = session_id,
      integrationId = payload.integrationId,
      saveId = payload.saveId,
      worldId = payload.worldId,
      playerId = payload.playerId,
      engineVersion = engine_version,
      modVersion = MOD_VERSION,
    }
    write_json(state_dir .. "/session.json", claimed)
    local world_name = world:match("([^/\\]+)$") or world
    return {
      ok = true,
      result = {
        sessionId = session_id,
        worldRevision = world_revision,
        engineVersion = engine_version,
        modVersion = MOD_VERSION,
        worldName = world_name,
        claimed = claimed,
      },
    }
  elseif op == "observation_query" then
    if type(payload) ~= "table" or payload.kind ~= "world_node" then
      return {ok = false, error = "unsupported_observation_kind", detail = "supported kind: world_node"}
    end
    local observed = observe_node(payload.parameters)
    if not observed.ok then
      return {ok = false, error = observed.code, detail = observed.detail}
    end
    return {
      ok = true,
      result = {
        kind = "world_node",
        data = observed.data,
        worldRevision = observed.worldRevision,
        rendered = observed.rendered,
      },
    }
  elseif op == "action_execute" then
    if type(payload) ~= "table" or type(payload.actionId) ~= "string" then
      return {ok = false, error = "invalid_action", detail = "actionId required"}
    end
    local action
    if payload.actionId == "place_node" then
      action = action_place_node(payload.arguments)
    elseif payload.actionId == "move_entity" then
      action = action_move_entity(payload.arguments)
    else
      return {ok = false, error = "unknown_action", detail = "unsupported actionId: " .. payload.actionId}
    end
    if not action.ok then
      return {ok = false, error = action.code, detail = action.detail}
    end
    return {
      ok = true,
      result = {
        status = action.status,
        result = action.result,
        evidence = action.evidence,
        postcondition = action.postcondition,
        worldRevision = action.worldRevision,
        code = action.code,
      },
    }
  elseif op == "speech_deliver" then
    if type(payload) ~= "table" or type(payload.text) ~= "string" or #payload.text == 0 then
      return {ok = false, error = "invalid_speech", detail = "non-empty text required"}
    end
    local players = core.get_connected_players()
    local names = {}
    for i = 1, #players do
      names[#names + 1] = players[i]:get_player_name()
    end
    core.chat_send_all(payload.text)
    return {
      ok = true,
      result = {
        accepted = true,
        deliveryId = payload.deliveryId,
        recipientCount = #names,
        recipients = table.concat(names, ","),
        chatFunction = "core.chat_send_all",
        textBytes = #payload.text,
      },
    }
  elseif op == "session_stop" then
    local stop_epoch = type(payload) == "table" and is_int(payload.stopEpoch) and payload.stopEpoch or 0
    local reason = type(payload) == "table" and payload.reason or ""
    if stopping then
      return {
        ok = true,
        result = {stopEpoch = stop_epoch, status = "cancelled", alreadyStopping = true},
      }
    end
    stopping = true
    write_json(state_dir .. "/stop.json", {stopEpoch = stop_epoch, reason = tostring(reason)})
    return {
      ok = true,
      result = {
        stopEpoch = stop_epoch,
        status = "cancelled",
        engine = "core.request_shutdown",
        alreadyStopping = false,
      },
    }
  end
  return {ok = false, error = "unknown_operation", detail = tostring(op)}
end

local ready_written = false

core.register_globalstep(function(dtime)
  if not ready_written then
    ready_written = true
    write_json(state_dir .. "/ready.json", {
      engineVersion = core.get_version().string,
      modVersion = MOD_VERSION,
      worldPath = world,
      worldName = world:match("([^/\\]+)$") or world,
      worldRevision = world_revision,
    })
  end
  if stopping then return end
  local names = core.get_dir_list(cmd_dir, false)
  if not names then return end
  table.sort(names)
  for i = 1, #names do
    local name = names[i]
    if name:sub(-5) == ".json" and not processed[name] then
      processed[name] = true
      local req_id = name:sub(1, -6)
      local raw = read_text(cmd_dir .. "/" .. name)
      local req, parse_err = core.parse_json(raw or "", nil, true)
      local reply
      if type(req) == "table" and type(req.id) == "string" and req.id == req_id then
        local ok, result = pcall(handle_request, req)
        if ok then
          reply = result
        else
          reply = {ok = false, error = "handler_exception", detail = tostring(result)}
        end
        reply.id = req.id
        reply.op = req.op
      else
        reply = {
          id = req_id,
          op = "invalid",
          ok = false,
          error = "invalid_request",
          detail = tostring(parse_err),
        }
      end
      write_json(reply_dir .. "/" .. req_id .. ".json", reply)
      if stopping then
        write_json(state_dir .. "/shutdown_requested.json", {requestId = req_id})
        core.request_shutdown()
        return
      end
    end
  end
end)

core.register_on_joinplayer(function(player)
  local name = player:get_player_name()
  local connected = core.get_connected_players()
  write_json(state_dir .. "/player_joined.json", {player = name, connected = #connected})
  local formspec = "size[8,4]label[1,0.5;GameBuddy Companion]label[1,1.2;Invite companion to this world?]"
    .. "button[1,2.5;2,0.8;confirm;Confirm]button[5,2.5;2,0.8;decline;Decline]"
  core.show_formspec(name, "gamebuddy_probe:confirm", formspec)
  write_json(state_dir .. "/formspec_shown.json", {
    player = name,
    formname = "gamebuddy_probe:confirm",
    formspec = formspec,
  })
end)

core.register_on_player_receive_fields(function(player, formname, fields)
  if formname ~= "gamebuddy_probe:confirm" then return end
  local name = player:get_player_name()
  local action = "other"
  if fields.confirm then
    action = "confirm"
  elseif fields.decline then
    action = "decline"
  end
  write_json(state_dir .. "/formspec_fields.json", {
    player = name,
    action = action,
    confirm = fields.confirm and "yes" or "",
    decline = fields.decline and "yes" or "",
    quit = fields.quit and "yes" or "",
  })
  if action == "confirm" then
    core.chat_send_player(name, "Companion invitation confirmed.")
  elseif action == "decline" then
    core.chat_send_player(name, "Companion invitation declined.")
  end
end)
