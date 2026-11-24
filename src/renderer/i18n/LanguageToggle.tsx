import { Languages } from 'lucide-react';
import { useSyncExternalStore } from 'react';
import { Button } from '../../components/ui/button';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
} from '../../components/ui/dropdown-menu';
import { isLanguagePreference } from '../../shared/i18n/language';
import { getLanguagePreference, setLanguagePreference, subscribeLanguage, uiText } from './text';

export function LanguageToggle() {
  const preference = useSyncExternalStore(subscribeLanguage, getLanguagePreference);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={uiText('界面语言')}
            title={uiText('界面语言')}
          />
        }
      >
        <Languages />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuRadioGroup
          value={preference}
          onValueChange={(value) => {
            if (isLanguagePreference(value)) setLanguagePreference(value);
          }}
        >
          <DropdownMenuRadioItem value="system">{uiText('跟随系统')}</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="zh" lang="zh-CN">
            中文
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="en" lang="en">
            English
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
