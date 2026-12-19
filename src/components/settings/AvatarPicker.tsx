import { useId, useState } from 'react'
import Avatar from '../Avatar'
import { AVATAR_GROUPS, AVATARS, type AvatarGroup, type AvatarId } from '../../lib/avatars'

type Filter = 'All' | Exclude<AvatarGroup, 'Default'>
const FILTERS: readonly Filter[] = ['All', ...AVATAR_GROUPS.filter((group): group is Exclude<AvatarGroup, 'Default'> => group !== 'Default')]

export default function AvatarPicker({ value, name, disabled, onChange }: { value: AvatarId; name: string; disabled: boolean; onChange: (id: AvatarId) => void }) {
  const groupName = useId()
  const [filter, setFilter] = useState<Filter>('All')
  const visibleGroups = filter === 'All' ? AVATAR_GROUPS : [filter]

  return <fieldset className="avatar-picker" disabled={disabled}>
    <legend>Choose your avatar</legend>
    <div className="avatar-picker__current"><Avatar avatar={value} name={name} /><span>{AVATARS.find(avatar => avatar.id === value)?.label}<small>Save your profile to use this across your devices.</small></span></div>
    <div className="avatar-picker__filters" role="group" aria-label="Filter avatars by theme">
      {FILTERS.map((item) => (
        <button
          key={item}
          type="button"
          className={`avatar-picker__filter${filter === item ? ' avatar-picker__filter--active' : ''}`}
          aria-pressed={filter === item}
          onClick={() => setFilter(item)}
        >
          {item}
        </button>
      ))}
    </div>
    {visibleGroups.map(group => <div className="avatar-picker__group" key={group}>
      <p>{group}</p><div className="avatar-picker__grid">{AVATARS.filter(avatar => avatar.group === group).map(avatar => <label className="avatar-picker__option" key={avatar.id}>
        <input type="radio" name={groupName} value={avatar.id} checked={value === avatar.id} onChange={() => onChange(avatar.id)} />
        <span className="avatar-picker__tile"><Avatar avatar={avatar.id} name={name} /><span>{avatar.label}</span></span>
      </label>)}</div>
    </div>)}
  </fieldset>
}
