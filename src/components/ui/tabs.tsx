import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '../../lib/utils';
import { Tabs as TabsPrimitive } from '@base-ui/react/tabs';

type TabsProps = Omit<TabsPrimitive.Root.Props, 'onValueChange'> & {
  activationMode?: 'automatic' | 'manual';
  onValueChange?: (value: string, eventDetails: TabsPrimitive.Root.ChangeEventDetails) => void;
};

const TabsActivationContext = React.createContext<'automatic' | 'manual'>('automatic');

function Tabs({
  className,
  orientation = 'horizontal',
  activationMode = 'automatic',
  onValueChange,
  ...props
}: TabsProps) {
  return (
    <TabsActivationContext.Provider value={activationMode}>
      <TabsPrimitive.Root
        data-slot="tabs"
        data-orientation={orientation}
        orientation={orientation}
        className={(state) =>
          cn(
            'group/tabs flex gap-2 data-[orientation=horizontal]:flex-col',
            typeof className === 'function' ? className(state) : className,
          )
        }
        onValueChange={(value, eventDetails) => {
          if (value !== null) onValueChange?.(String(value), eventDetails);
        }}
        {...props}
      />
    </TabsActivationContext.Provider>
  );
}

const tabsListVariants = cva(
  'group/tabs-list inline-flex w-fit items-center justify-center rounded-lg p-[3px] text-muted-foreground group-data-[orientation=horizontal]/tabs:h-9 group-data-[orientation=vertical]/tabs:h-fit group-data-[orientation=vertical]/tabs:flex-col data-[variant=line]:rounded-none',
  {
    variants: {
      variant: {
        default: 'bg-muted',
        line: 'gap-1 bg-transparent',
      },
    },
    defaultVariants: {
      variant: 'default',
    },
  },
);

function TabsList({
  className,
  variant = 'default',
  ...props
}: TabsPrimitive.List.Props & VariantProps<typeof tabsListVariants>) {
  const activationMode = React.useContext(TabsActivationContext);
  return (
    <TabsPrimitive.List
      data-slot="tabs-list"
      data-variant={variant}
      activateOnFocus={activationMode === 'automatic'}
      className={(state) =>
        cn(
          tabsListVariants({ variant }),
          typeof className === 'function' ? className(state) : className,
        )
      }
      {...props}
    />
  );
}

function TabsTrigger({
  className,
  onKeyDown,
  disabled,
  render,
  ...props
}: TabsPrimitive.Tab.Props) {
  return (
    <TabsPrimitive.Tab
      data-slot="tabs-trigger"
      disabled={disabled}
      className={(state) =>
        cn(
          "relative inline-flex h-[calc(100%-1px)] flex-1 items-center justify-center gap-1.5 rounded-md border border-transparent px-2 py-1 text-sm font-medium whitespace-nowrap text-foreground/60 transition-all group-data-[orientation=vertical]/tabs:w-full group-data-[orientation=vertical]/tabs:justify-start hover:text-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-1 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50 group-data-[variant=default]/tabs-list:data-[state=active]:shadow-sm group-data-[variant=line]/tabs-list:data-[state=active]:shadow-none dark:text-muted-foreground dark:hover:text-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
          'group-data-[variant=line]/tabs-list:bg-transparent group-data-[variant=line]/tabs-list:data-[state=active]:bg-transparent dark:group-data-[variant=line]/tabs-list:data-[state=active]:border-transparent dark:group-data-[variant=line]/tabs-list:data-[state=active]:bg-transparent',
          'data-[state=active]:bg-background data-[state=active]:text-foreground dark:data-[state=active]:border-input dark:data-[state=active]:bg-input/30 dark:data-[state=active]:text-foreground',
          'after:absolute after:bg-foreground after:opacity-0 after:transition-opacity group-data-[orientation=horizontal]/tabs:after:inset-x-0 group-data-[orientation=horizontal]/tabs:after:bottom-[-5px] group-data-[orientation=horizontal]/tabs:after:h-0.5 group-data-[orientation=vertical]/tabs:after:inset-y-0 group-data-[orientation=vertical]/tabs:after:-right-1 group-data-[orientation=vertical]/tabs:after:w-0.5 group-data-[variant=line]/tabs-list:data-[state=active]:after:opacity-100',
          typeof className === 'function' ? className(state) : className,
        )
      }
      onKeyDown={(event) => {
        onKeyDown?.(event);
        if (event.defaultPrevented || disabled || (event.key !== 'Enter' && event.key !== ' '))
          return;
        // 统一在按下时激活一次，同时阻止浏览器和 Base UI 再次合成点击。
        // 否则 Space 会把同一次离开操作排成两个确认框。
        event.preventDefault();
        event.preventBaseUIHandler();
        if (!event.repeat) event.currentTarget.click();
      }}
      render={
        render ??
        ((elementProps, state) => (
          <button {...elementProps} data-state={state.active ? 'active' : 'inactive'} />
        ))
      }
      {...props}
    />
  );
}

function TabsContent({ className, render, ...props }: TabsPrimitive.Panel.Props) {
  return (
    <TabsPrimitive.Panel
      data-slot="tabs-content"
      className={(state) =>
        cn('flex-1 outline-none', typeof className === 'function' ? className(state) : className)
      }
      render={
        render ??
        ((elementProps, state) => (
          <div {...elementProps} data-state={state.hidden ? 'inactive' : 'active'} />
        ))
      }
      {...props}
    />
  );
}

export { Tabs, TabsList, TabsTrigger, TabsContent, tabsListVariants };
